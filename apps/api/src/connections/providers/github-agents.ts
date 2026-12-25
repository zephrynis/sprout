/** What agents need to know about a repository on GitHub. */
import { z } from 'zod'
import { type ProviderClient, ProviderError } from '../client.ts'
import type { AgentHost, FailedCheck, RepoRef } from '../code-host.ts'
import { CHECK_STATE, parsed, repoPath, requireSame } from './github-pulls.ts'

const repository = z.object({
  id: z.number(),
  full_name: z.string(),
  private: z.boolean(),
  /** Older Enterprise Servers leave it out. */
  visibility: z.string().optional(),
  default_branch: z.string().nullish(),
  archived: z.boolean().optional(),
  permissions: z.object({ push: z.boolean() }).optional(),
})

const checkRuns = z.object({
  total_count: z.number(),
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullish(),
      app: z.object({ slug: z.string().nullish() }).nullish(),
      output: z.object({ title: z.string().nullish(), summary: z.string().nullish(), text: z.string().nullish(), annotations_count: z.number().nullish() }).nullish(),
    }),
  ),
})
const annotations = z.array(z.object({ path: z.string(), start_line: z.number().nullish(), annotation_level: z.string().nullish(), message: z.string().nullish() }))
const statuses = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), description: z.string().nullish() })) })

/** The most failed checks whose output is read. One cause often fails many. */
const MAX_OUTPUTS = 10
const END_OF_LOG = 256 * 1024
/** Kept of one log, up to its last error. */
const MAX_LOG = 6000

/**
 * The part of a job's log that says why it failed: what comes before the last error, because the steps that
 * clean up come after it. Without the times and colours that GitHub and programs add.
 */
export function endOfLog(log: string) {
  const lines = log.split(/\r?\n/).map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\x1b\[[\d;?]*[A-Za-z]/g, ''))
  const last = lines.findLastIndex((line) => line.startsWith('##[error]'))
  return (last === -1 ? lines : lines.slice(0, last + 1)).join('\n').trimEnd().slice(-MAX_LOG)
}

/** What one of them says. Whatever cannot be read is left out, because the rest is of use without it. */
async function outputOf(client: ProviderClient, repo: RepoRef, { id, app, output }: z.infer<typeof checkRuns>['check_runs'][number]) {
  const root = `${client.apiUrl}${repoPath(repo)}`
  const read = async <T>(address: string, options: { text?: boolean; endOfLog?: number; timeoutMs?: number }, use: (response: { data: unknown; text: string }) => T) => {
    try {
      const response = await client.request(address, options)
      return response.status === 200 ? use(response) : null
    } catch (error) {
      if (error instanceof ProviderError && error.kind !== 'rejected') return null
      throw error
    }
  }
  const [notes, log] = await Promise.all([
    output?.annotations_count
      ? read(`${root}/check-runs/${id}/annotations?per_page=30`, {}, ({ data }) => annotations.safeParse(data).data)
      : null,
    // A job of GitHub Actions has the same number as its check.
    app?.slug === 'github-actions' ? read(`${root}/actions/jobs/${id}/logs`, { text: true, endOfLog: END_OF_LOG, timeoutMs: 20_000 }, ({ text }) => endOfLog(text)) : null,
  ])
  const failures = (notes ?? []).filter(({ annotation_level }) => annotation_level === 'failure')
  const parts = [output?.title, output?.summary, output?.text, ...failures.map(({ path, start_line, message }) => `${path}${start_line ? `:${start_line}` : ''}: ${message ?? ''}`), log]
  return parts.map((part) => part?.trim()).filter(Boolean).join('\n\n') || null
}

export const githubAgents: AgentHost = {
  async repository(client, repo) {
    const { data } = await client.api(repoPath(repo))
    const row = parsed(client, repository, data)
    requireSame(client, repo, row.id)
    const { visibility } = row
    return {
      name: row.full_name,
      visibility: visibility === 'public' || visibility === 'private' || visibility === 'internal' ? visibility : row.private ? 'private' : 'unknown',
      canWrite: row.permissions?.push === true && !row.archived,
      defaultBranch: row.default_branch ?? null,
    }
  },

  async branchCommit(client, repo, branch) {
    const response = await client.request(`${client.apiUrl}${repoPath(repo)}/branches/${encodeURIComponent(branch)}`)
    if (response.status === 404) return null
    if (response.status !== 200) throw client.failure(response)
    return parsed(client, z.object({ commit: z.object({ sha: z.string() }) }), response.data).commit.sha
  },

  async failedChecks(client, repo, commit) {
    const address = `${client.apiUrl}${repoPath(repo)}/commits/${encodeURIComponent(commit)}`
    const [runs, others] = await Promise.all([client.request(`${address}/check-runs?per_page=100`), client.request(`${address}/status?per_page=100`)])
    for (const response of [runs, others]) {
      // An account may be allowed to read only one of the two, or neither. Being told to wait is something else.
      const isRefused = [403, 404].includes(response.status) && client.failure(response).retryAt === null
      if (response.status !== 200 && !isRefused) throw client.failure(response)
    }
    const found = runs.status === 200 ? parsed(client, checkRuns, runs.data) : null
    const failed = (found?.check_runs ?? []).filter(({ status, conclusion }) => status === 'completed' && !CHECK_STATE[conclusion ?? ''])
    const checks = await Promise.all(
      failed.map(async (run, i): Promise<FailedCheck> => ({ id: `run-${run.id}`, name: run.name, output: i < MAX_OUTPUTS ? await outputOf(client, repo, run) : null })),
    )
    const rows = others.status === 200 ? parsed(client, statuses, others.data).statuses : []
    for (const { context, state, description } of rows) {
      if (state === 'failure' || state === 'error') checks.push({ id: `status-${context}`, name: context, output: description || null })
    }
    return { checks, isComplete: found !== null && found.total_count <= found.check_runs.length && others.status === 200 }
  },

  cloneUrl: (baseUrl, name) => `${baseUrl}/${name}.git`,

  async protection(client, repo, branch) {
    const address = `${client.apiUrl}${repoPath(repo)}`
    const name = encodeURIComponent(branch)
    const asked = client.request(`${address}/branches/${name}`)
    // Not needed if the rules say enough.
    asked.catch(() => {})
    // Rulesets can be read by whoever can read the repository.
    const rules = await client.request(`${address}/rules/branches/${name}`, { query: { per_page: 100 } })
    if (rules.status === 200 && parsed(client, z.array(z.object({ type: z.string() })), rules.data).some(({ type }) => type === 'pull_request')) {
      return 'protected'
    }
    const found = await asked
    if (found.status !== 200 || rules.status !== 200) return 'unknown'
    // What the older kind of protection asks for is only shown to administrators, so all that is known is that there is some.
    return parsed(client, z.object({ protected: z.boolean() }), found.data).protected ? 'unknown' : 'missing'
  },
}
