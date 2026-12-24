/** What agents need to know about a repository on GitHub. */
import { z } from 'zod'
import type { AgentHost } from '../code-host.ts'
import { parsed, repoPath, requireSame } from './github-pulls.ts'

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

  cloneUrl: (baseUrl, name) => `${baseUrl}/${name}.git`,
}
