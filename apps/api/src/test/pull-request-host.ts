/**
 * Test support: the pull request half of the stand-in code hosts. One plain description of each
 * pull request is shown in GitHub's, GitLab's or Forgejo's words, so the same tests run on all three.
 *
 * Every request that would change something is kept in `writes`, whether or not it was allowed, so
 * a test can also show what was never sent.
 */
import { randomBytes } from 'node:crypto'
import type { Kind } from './code-host.ts'

export interface Person {
  id: number
  login: string
}
export interface StandInComment {
  id: number
  user: Person
  body: string
  created: string
  updated: string
  bot?: boolean
  /** The review it came with. */
  review?: number
}
export interface StandInThread {
  id: string
  path: string
  line: number
  startLine?: number
  side: 'old' | 'new'
  resolved: boolean
  outdated: boolean
  comments: StandInComment[]
}
export interface StandInReview {
  id: number
  user: Person
  state: 'approved' | 'changes_requested' | 'commented' | 'dismissed'
  body: string
  at: string
  commit: string
}
export interface StandInFile {
  path: string
  previousPath?: string
  status: 'added' | 'modified' | 'removed' | 'renamed'
  patch: string | null
  /** The whole file, after the change. */
  contents?: string
}
export interface StandInPull {
  repoId: number
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  draft: boolean
  merged: boolean
  author: Person
  source: string
  target: string
  sha: string
  /** The commit of the target branch it is compared with. */
  base: string
  labels: string[]
  requested: Person[]
  reviews: StandInReview[]
  comments: StandInComment[]
  threads: StandInThread[]
  files: StandInFile[]
  /** `output`: what a check says about itself. `log`: that of its job, for one of GitHub Actions. */
  checks: { name: string; state: 'pending' | 'success' | 'failure'; kind?: 'run' | 'status'; output?: string; log?: string }[]
  autoMerge: boolean
  queued?: boolean
  endedBy: Person | null
  created: string
  updated: string
  /** Behind its target branch. */
  behind: boolean
  conflicts: boolean
  /** Draft notes on GitLab that have not been published. */
  drafts: { id: number; user: Person; note: string; position?: any }[]
}
export interface Write {
  method: string
  path: string
  body: any
  login: string | null
}

let nextId = 5000
const id = () => ++nextId
const now = () => new Date().toISOString()
export const newSha = () => randomBytes(20).toString('hex')

/** A pull request with sensible contents, changed as a test needs. */
export function pull(given: Partial<StandInPull> & Pick<StandInPull, 'repoId' | 'number' | 'author'>): StandInPull {
  const at = new Date(Date.now() - 60 * 60_000).toISOString()
  return {
    title: `Change ${given.number}`,
    body: '',
    state: 'open',
    draft: false,
    merged: false,
    source: `branch-${given.number}`,
    target: 'main',
    sha: newSha(),
    base: 'base',
    labels: [],
    requested: [],
    reviews: [],
    comments: [],
    threads: [],
    files: [
      { path: 'src/greet.ts', status: 'modified', patch: '@@ -1,3 +1,4 @@\n export function greet() {\n-  return "hi"\n+  const name = "Ada"\n+  return `hi ${name}`\n }', contents: 'export function greet() {\n  const name = "Ada"\n  return `hi ${name}`\n}\n' },
      { path: 'src/greet.test.ts', status: 'added', patch: '@@ -0,0 +1,2 @@\n+test("greets", () => {})\n+test("greets twice", () => {})', contents: 'test("greets", () => {})\ntest("greets twice", () => {})\n' },
    ],
    checks: [],
    autoMerge: false,
    endedBy: null,
    created: at,
    updated: at,
    behind: false,
    conflicts: false,
    drafts: [],
    ...given,
  }
}

export const comment = (user: Person, body: string, given: Partial<StandInComment> = {}): StandInComment => {
  const at = now()
  return { id: id(), user, body, created: at, updated: at, ...given }
}
export const review = (user: Person, state: StandInReview['state'], commit: string, body = ''): StandInReview => ({
  id: id(), user, state, body, commit, at: now(),
})

export interface PullState {
  pulls: StandInPull[]
  writes: Write[]
  /** Ends the connection after carrying out a change, so that no answer arrives. */
  loseAnswers: boolean
  /** Answers changes with this status instead of carrying them out, optionally only at matching paths. */
  refuseWrites: { status: number; path?: RegExp } | null
  /** Merges that have been accepted but not carried out. Null: merges happen at once. */
  pendingMerge: { uuid: string; run: () => void } | null
  holdMerges: boolean
  /** What the repository allows. */
  mergeMethods: string[]
  autoMergeAllowed: boolean
  blocked: boolean
  branches: string[]
  labels: string[]
  /** Checks cannot be read with this host's tokens. */
  hideCheckRuns: boolean
  /** Logins of those GitHub does not count as belonging to the repository. */
  outsiders: string[]
  /** Where the logs of jobs are kept, which is another address than GitHub's own. Null: they cannot be read. */
  logStore: string | null
  /** Runs after a pull request has been read and before a change is carried out. */
  beforeWrite: (() => void) | null
  /** The commit each branch is at, for what asks about one branch. */
  heads: Record<string, string>
  /** What GitHub's rulesets ask of every branch. Null: a server that does not say. */
  branchRules: string[] | null
  /** Branches with the older kind of protection. */
  protectedBranches: string[]
  /** What GitHub says of every repository. */
  isFork: boolean
  forksCount: number
  reruns: number[]
  version: string
  /** GitHub's stacks, each from the bottom up. Null: a server that has none yet. */
  stacks: { number: number; base: string; pulls: number[] }[] | null
}
export const newPullState = (): PullState => ({
  pulls: [], writes: [], loseAnswers: false, refuseWrites: null, pendingMerge: null, holdMerges: false,
  mergeMethods: ['merge', 'squash'], autoMergeAllowed: true, blocked: false, branches: ['main', 'feature'],
  labels: ['bug', 'docs'], hideCheckRuns: false, beforeWrite: null, heads: {}, reruns: [], version: '17.0.0', stacks: [],
  branchRules: [], protectedBranches: [], isFork: false, forksCount: 0, outsiders: [], logStore: null,
})

interface Repo {
  id: number
  name: string
  private: boolean
  readers: string[]
  /** Those who may change it. Everyone who can read it, unless given. */
  writers?: string[]
}
interface Call {
  kind: Kind
  baseUrl: string
  method: string
  /** Without the API's prefix. */
  route: string
  url: URL
  body: string
  headers: Record<string, string | string[] | undefined>
  person: Person | null
  /** The repositories this token can read. */
  repos: Repo[]
  /** An installation's token, or one without write permissions. */
  readOnly: boolean
  /** Who the names in a request are. */
  people: Person[]
  json: (value: unknown, status?: number, headers?: Record<string, string>) => void
  text: (value: string) => void
  empty: (status?: number) => void
  refuse: (status: number) => void
  drop: () => void
}

const count = (file: StandInFile, sign: string) => file.patch?.split('\n').filter((line) => line.startsWith(sign)).length ?? 0
const total = (pull: StandInPull, sign: string) => pull.files.reduce((sum, file) => sum + count(file, sign), 0)

/** Answers a request about pull requests. False if it is about something else. */
export function answerPulls(state: PullState, call: Call): boolean {
  const { kind, route, method, url, json, refuse } = call
  const input = (() => {
    try {
      return JSON.parse(call.body)
    } catch {
      return {}
    }
  })()
  const page = <T>(items: T[], size = kind === 'forgejo' ? 'limit' : 'per_page') => {
    const per = Number(url.searchParams.get(size) ?? 30)
    const start = (Number(url.searchParams.get('page') ?? 1) - 1) * per
    return items.slice(start, start + per)
  }
  const total_ = (items: unknown[]) => ({ 'X-Total-Count': String(items.length) })

  // --- Which repository and pull request -------------------------------------------------------
  const isGraphQL = kind === 'github' && route === '/graphql'
  const [, wanted, rest = ''] =
    (kind === 'gitlab' ? /^\/projects\/(\d+)(\/.*)?$/ : /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/).exec(route) ??
    /^\/repositories\/(\d+)$/.exec(route) ?? []
  if (!isGraphQL && wanted === undefined) return false
  const find = (name: string) => call.repos.find((repo) => String(repo.id) === name || repo.name === decodeURIComponent(name))
  const isMutation = isGraphQL ? /^\s*mutation/.test(input.query ?? '') : method !== 'GET'
  const repo = isGraphQL ? find(`${input.variables?.owner}/${input.variables?.name}`) : find(wanted)
  if (isMutation) state.writes.push({ method, path: route, body: input, login: call.person?.login ?? null })
  if (!repo && !(isGraphQL && !input.variables?.owner)) {
    if (isGraphQL) json({ data: null, errors: [{ type: 'NOT_FOUND', message: `secret ${call.body}` }] })
    else refuse(404)
    return true
  }
  const mayWrite = !call.readOnly && call.person !== null && (!repo || (repo.writers ?? repo.readers).includes(call.person.login))
  const pulls = state.pulls.filter((one) => !repo || one.repoId === repo.id)

  if (isMutation) {
    state.beforeWrite?.()
    if (state.refuseWrites && (state.refuseWrites.path?.test(route) ?? true)) {
      if (state.refuseWrites.status === 401) {
        // Reject the first attempt only, so the client can refresh and retry.
        state.refuseWrites = null
        refuse(401)
      } else if (isGraphQL) json({ data: null, errors: [{ type: state.refuseWrites.status === 403 ? 'FORBIDDEN' : 'UNPROCESSABLE', message: 'no' }] })
      else refuse(state.refuseWrites.status)
      return true
    }
  }
  /** Carries out a change, then answers, unless answers are being lost. */
  const done = (value: unknown, status = 200) => {
    if (state.loseAnswers) call.drop()
    else if (value === undefined) call.empty(status)
    else json(value, status)
    return true
  }
  const touch = (one: StandInPull) => (one.updated = now())
  const web = (one: StandInPull) => `${call.baseUrl}/${repo?.name}/${kind === 'gitlab' ? '-/merge_requests' : kind === 'github' ? 'pull' : 'pulls'}/${one.number}`
  const merge = (one: StandInPull, by: Person) => {
    Object.assign(one, { merged: true, state: 'closed', autoMerge: false, endedBy: by })
    touch(one)
  }
  /** The ones GitHub merges along with this one. */
  const belowOf = (one: StandInPull) => {
    const layers = state.stacks?.find((stack) => stack.pulls.includes(one.number))?.pulls ?? []
    return pulls.filter((row) => row.state === 'open' && layers.slice(0, Math.max(0, layers.indexOf(one.number))).includes(row.number))
  }
  const statusesOf = (sha: string) => state.pulls.filter((one) => one.sha === sha).flatMap((one) => one.checks)

  // --- Shapes ----------------------------------------------------------------------------------
  const lab = (person: Person | null) => (person ? { id: person.id, username: person.login } : null)
  const show = (one: StandInPull): any => {
    if (kind === 'gitlab') {
      return {
        iid: one.number, title: one.draft ? `Draft: ${one.title}` : one.title, description: one.body, web_url: web(one), draft: one.draft,
        state: one.merged ? 'merged' : one.state === 'open' ? 'opened' : 'closed',
        author: lab(one.author), source_branch: one.source, target_branch: one.target, sha: one.sha, labels: one.labels,
        created_at: one.created, updated_at: one.updated, merged_at: one.merged ? one.updated : null, closed_at: one.state === 'closed' && !one.merged ? one.updated : null,
        reviewers: [...one.requested, ...one.reviews.map(({ user }) => user)].map(lab), merge_when_pipeline_succeeds: one.autoMerge,
        merge_user: one.merged ? lab(one.endedBy) : null, closed_by: one.merged ? null : lab(one.endedBy),
        detailed_merge_status: one.merged || one.state === 'closed' ? 'not_open' : one.draft ? 'draft_status' : one.conflicts ? 'conflict' : state.blocked ? 'not_approved' : one.behind ? 'need_rebase' : 'mergeable',
        user: { can_merge: mayWrite }, diff_refs: { base_sha: one.base, start_sha: 'start', head_sha: one.sha },
      }
    }
    const branch = (ref: string, sha: string) => ({ ref, sha, repo: { id: one.repoId }, repo_id: one.repoId })
    return {
      number: one.number, node_id: `PR_${one.number}`, title: kind === 'forgejo' && one.draft ? `WIP: ${one.title}` : one.title, body: one.body, html_url: web(one), state: one.state, draft: one.draft,
      user: one.author, head: branch(one.source, one.sha), base: branch(one.target, one.base), labels: one.labels.map((name) => ({ name })),
      created_at: one.created, updated_at: one.updated, merged_at: one.merged ? one.updated : null, closed_at: one.state === 'closed' ? one.updated : null,
      merged: one.merged, mergeable: !one.conflicts, additions: total(one, '+'), deletions: total(one, '-'), changed_files: one.files.length,
      requested_reviewers: one.requested, requested_teams: [], merge_base: one.behind ? 'older' : one.base, auto_merge: one.autoMerge ? {} : null, merged_by: one.merged ? one.endedBy : null,
      ...(state.stacks?.some((stack) => stack.pulls.includes(one.number)) ? { stack: { base: { ref: 'main', sha: 'base' }, position: state.stacks.find((stack) => stack.pulls.includes(one.number))!.pulls.indexOf(one.number) + 1 } } : {}),
    }
  }
  const associationOf = ({ login }: Person) => (state.outsiders.includes(login) ? 'NONE' : 'MEMBER')
  const showComment = (one: StandInPull, item: StandInComment) => ({
    id: item.id, user: { ...item.user, type: item.bot ? 'Bot' : 'User' }, body: item.body, created_at: item.created, updated_at: item.updated, author_association: associationOf(item.user),
    html_url: `${web(one)}#issuecomment-${item.id}`,
    issue_url: `${call.baseUrl}/api/v3/repos/${repo?.name}/issues/${one.number}`, pull_request_url: kind === 'github' ? `${call.baseUrl}/api/v3/repos/${repo?.name}/pulls/${one.number}` : web(one),
  })

  // --- GraphQL ------------------------------------------------------------------------------------
  if (isGraphQL) return answerGraphQL()

  // --- The repository itself ------------------------------------------------------------------------
  if (rest === '') {
    json(
      kind === 'gitlab'
        ? { id: repo!.id, path_with_namespace: repo!.name, web_url: `${call.baseUrl}/${repo!.name}`, visibility: 'private', default_branch: 'main', permissions: { project_access: { access_level: mayWrite ? 40 : 20 } }, merge_method: 'merge', squash_option: 'default_off' }
        : {
            id: repo!.id, full_name: repo!.name, html_url: `${call.baseUrl}/${repo!.name}`, private: repo!.private, visibility: repo!.private ? 'private' : 'public', default_branch: 'main', fork: state.isFork, forks_count: state.forksCount,
            permissions: { admin: false, push: mayWrite, pull: true, triage: mayWrite }, allow_merge_commits: state.mergeMethods.includes('merge'), allow_squash_merge: state.mergeMethods.includes('squash'),
            allow_rebase: state.mergeMethods.includes('rebase'), allow_rebase_explicit: false, allow_fast_forward_only_merge: false, default_merge_style: 'merge',
          },
    )
    return true
  }
  if (method === 'GET' && (rest === '/branches' || rest === '/repository/branches')) {
    json(page(state.branches).map((name) => ({ name })), 200, total_(state.branches))
    return true
  }
  const [, oneBranch] = (method === 'GET' && kind === 'github' && /^\/branches\/(.+)$/.exec(rest)) || []
  if (oneBranch) {
    const sha = state.heads[decodeURIComponent(oneBranch)]
    if (sha) json({ name: decodeURIComponent(oneBranch), commit: { sha }, protected: state.protectedBranches.includes(decodeURIComponent(oneBranch)) })
    else refuse(404)
    return true
  }
  const [, oneRef] = (method === 'GET' && kind === 'github' && /^\/git\/ref\/heads\/(.+)$/.exec(rest)) || []
  if (oneRef) {
    const sha = state.heads[decodeURIComponent(oneRef)]
    if (sha) json({ ref: `refs/heads/${decodeURIComponent(oneRef)}`, object: { type: 'commit', sha } })
    else refuse(404)
    return true
  }
  if (method === 'GET' && kind === 'github' && rest.startsWith('/rules/branches/')) {
    if (state.branchRules) json(state.branchRules.map((type) => ({ type })))
    else refuse(403)
    return true
  }
  if (method === 'GET' && rest === '/labels') {
    json(page(state.labels).map((name, index) => ({ id: index + 1, name })), 200, total_(state.labels))
    return true
  }
  if (method === 'GET' && rest === '/installation') return false
  if (method === 'GET' && ['/assignees', '/collaborators', '/members/all', '/reviewers'].includes(rest)) {
    const people = call.people.filter(({ login }) => repo!.readers.includes(login))
    json(page(people).map((one) => (kind === 'gitlab' ? { ...lab(one), access_level: 30 } : one)), 200, total_(people))
    return true
  }

  // --- Commits, files and pipelines ---------------------------------------------------------------------
  const [, runsSha] = /^\/commits\/(\w+)\/check-runs$/.exec(rest) ?? []
  if (runsSha) {
    if (state.hideCheckRuns) refuse(403)
    else {
      const runs = statusesOf(runsSha).filter((check) => check.kind !== 'status')
      json({
        total_count: runs.length,
        check_runs: runs.map((check, index) => ({ id: index + 1, app: { slug: check.log === undefined ? 'other-ci' : 'github-actions' }, output: { title: null, summary: check.output ?? null, text: null, annotations_count: 0 }, name: check.name, status: check.state === 'pending' ? 'in_progress' : 'completed', conclusion: check.state === 'pending' ? null : check.state, html_url: `${call.baseUrl}/runs/1` })),
      })
    }
    return true
  }
  const [, statusSha] = /^\/(?:repository\/)?commits\/(\w+)\/status(?:es)?$/.exec(rest) ?? []
  if (statusSha) {
    const rows = statusesOf(statusSha).filter((check) => kind !== 'github' || check.kind === 'status')
    if (kind === 'gitlab') json(rows.map((check) => ({ name: check.name, status: check.state === 'failure' ? 'failed' : check.state, target_url: `${call.baseUrl}/jobs/1`, allow_failure: false })))
    else json({ statuses: rows.map((check) => ({ context: check.name, state: check.state, status: check.state, target_url: 'https://ci.example.com/1' })) })
    return true
  }
  const [, jobId] = /^\/actions\/jobs\/(\d+)\/logs$/.exec(rest) ?? []
  if (jobId) {
    if (state.logStore) json(undefined, 302, { Location: `${state.logStore}/${jobId}?signature=abc` })
    else refuse(403)
    return true
  }
  const [, contentPath] = /^\/(?:contents|raw|repository\/files)\/(.+?)(?:\/raw)?$/.exec(rest) ?? []
  if (contentPath && method === 'GET') {
    const file = pulls.filter((one) => one.sha === url.searchParams.get('ref')).flatMap((one) => one.files).find((one) => one.path === decodeURIComponent(contentPath))
    if (file?.contents === undefined) refuse(404)
    else call.text(file.contents)
    return true
  }
  if (rest === '/actions/runs' && method === 'GET') {
    const checks = statusesOf(url.searchParams.get('head_sha') ?? '')
    const runs = checks.map((check, index) => ({ id: 700 + index, status: check.state === 'pending' ? (kind === 'github' ? 'in_progress' : 'running') : kind === 'github' ? 'completed' : check.state, conclusion: check.state === 'pending' ? null : check.state }))
    json({ total_count: runs.length, workflow_runs: runs })
    return true
  }
  const [, rerun] = /^\/(?:actions\/runs\/(?:\d+)\/(?:rerun-failed-jobs|rerun)|pipelines\/(?:\d+)\/retry)$/.exec(rest) ? [null, /(\d+)/.exec(rest.replace(/^\/actions/, ''))![1]] : []
  if (rerun) {
    if (!mayWrite) return refuse(403), true
    state.reruns.push(Number(rerun))
    return done({}, 201)
  }

  // --- Lists and opening --------------------------------------------------------------------------------
  if (rest === '/pulls' || rest === '/merge_requests') {
    if (method === 'POST') {
      if (!mayWrite) return refuse(403), true
      const [source, target] = kind === 'gitlab' ? [input.source_branch, input.target_branch] : [input.head, input.base]
      if (!state.branches.includes(source) || pulls.some((one) => one.source === source && one.state === 'open')) return refuse(422), true
      const made = pull({ repoId: repo!.id, number: Math.max(0, ...pulls.map((one) => one.number)) + 1, author: call.person!, title: input.title.replace(/^(Draft|WIP): /, ''), body: input.body ?? input.description ?? '', source, target, draft: input.draft ?? /^(Draft|WIP): /.test(input.title), created: now(), updated: now() })
      state.pulls.push(made)
      return done(show(made), 201)
    }
    const since = url.searchParams.get('updated_after')
    const openOnly = ['open', 'opened'].includes(url.searchParams.get('state') ?? '')
    const head = kind === 'github' ? url.searchParams.get('head') : null
    const rows = pulls.filter((one) => (!head || head === `${repo!.name.split('/')[0]}:${one.source}`) && (!since || one.updated >= since) && (!openOnly || one.state === 'open')).sort((a, b) => b.updated.localeCompare(a.updated))
    const etag = `"${rows.map((one) => one.number + one.updated).join()}"`
    if (kind === 'github' && call.headers['if-none-match'] === etag) return call.empty(304), true
    json(page(rows).map(show), 200, { ...total_(rows), ...(kind === 'github' ? { ETag: etag } : {}) })
    return true
  }

  // --- Stacks ---------------------------------------------------------------------------------------------
  const [, stackNumber] = /^\/stacks(?:\/(\d+))?$/.exec(rest) ?? []
  if (kind === 'github' && method === 'GET' && rest.startsWith('/stacks')) {
    const showStack = (stack: { number: number; base: string; pulls: number[] }) => ({
      number: stack.number, base: { ref: stack.base }, open: true, pull_requests: stack.pulls.map((number) => show(pulls.find((row) => row.number === number)!)),
    })
    const wantedPull = Number(url.searchParams.get('pull_request'))
    const found = state.stacks?.find((stack) => stack.number === Number(stackNumber))
    if (!state.stacks || (stackNumber && !found)) refuse(404)
    else json(found ? showStack(found) : state.stacks.filter((stack) => stack.pulls.includes(wantedPull)).map(showStack))
    return true
  }

  // --- Comments addressed without their pull request -------------------------------------------------------
  const [, commentKind, commentId] = /^\/(issues|pulls)\/comments\/(\d+)$/.exec(rest) ?? []
  if (commentId) {
    for (const one of pulls) {
      const list = commentKind === 'issues' ? one.comments : one.threads.flatMap((thread) => thread.comments)
      const item = list.find((row) => row.id === Number(commentId))
      if (item) return changeComment(one, item)
    }
    refuse(404)
    return true
  }

  // --- One pull request -----------------------------------------------------------------------------------------
  const [, number, , rawPart = ''] = /^\/(?:pulls|issues|merge_requests)\/(\d+)(\.diff)?(\/.*)?$/.exec(rest) ?? []
  const one = pulls.find((row) => row.number === Number(number))
  if (!one) return refuse(404), true
  const part = rest.endsWith('.diff') ? '.diff' : rawPart
  const me = call.person
  const isIssue = rest.startsWith('/issues/')

  const [, mergeId] = /^\/merge-async\/(\w+)$/.exec(part) ?? []
  if (mergeId) {
    if (state.pendingMerge?.uuid !== mergeId) return refuse(404), true
    json({ status: state.holdMerges ? 'pending' : one.merged ? 'merged' : 'failed', details: { message: 'x' } })
    return true
  }
  if (method === 'GET' && /^\/notes\/\d+$/.test(part)) {
    const item = [...one.comments, ...one.threads.flatMap((thread) => thread.comments)].find((row) => row.id === Number(part.slice(7)))
    return item ? changeComment(one, item) : (refuse(404), true)
  }
  if (method === 'GET') {
    if (part === '') {
      const body = show(one)
      json(isIssue ? { number: one.number, closed_by: one.endedBy } : body)
    } else if (part === '/reviews') {
      json(page(one.reviews).map((row) => ({
        id: row.id, user: row.user, body: row.body, submitted_at: row.at, commit_id: row.commit, dismissed: row.state === 'dismissed', author_association: associationOf(row.user),
        state: { approved: 'APPROVED', changes_requested: kind === 'github' ? 'CHANGES_REQUESTED' : 'REQUEST_CHANGES', commented: kind === 'github' ? 'COMMENTED' : 'COMMENT', dismissed: 'DISMISSED' }[row.state],
        // Forgejo lists line comments under the review they came with; here the first has them all.
        comments_count: row === one.reviews[0] ? one.threads.flatMap((thread) => thread.comments).length : 0,
      })), 200, total_(one.reviews))
    } else if (/^\/reviews\/\d+\/comments$/.test(part)) {
      json(one.threads.flatMap((thread) => thread.comments.map((item) => ({ ...showComment(one, item), path: thread.path, position: thread.side === 'new' ? thread.line : 0, original_position: thread.side === 'old' ? thread.line : 0, extra_lines_count: 0, resolver: thread.resolved ? one.author : null }))))
    } else if (part === '/comments') json(page(one.comments).map((item) => showComment(one, item)))
    else if (part === '/timeline') json([null, ...(one.autoMerge ? [{ type: 'pull_scheduled_merge', user: one.author }] : []), ...(one.state === 'closed' && !one.merged ? [{ type: 'close', user: one.endedBy }] : [])])
    else if (part === '/files') json(page(one.files).map((file) => ({ filename: file.path, previous_filename: file.previousPath, status: file.status, additions: count(file, '+'), deletions: count(file, '-'), patch: file.patch ?? undefined })), 200, total_(one.files))
    else if (part === '.diff') {
      call.text(one.files.map((file) => [
        `diff --git a/${file.previousPath ?? file.path} b/${file.path}`,
        ...(file.status === 'added' ? ['new file mode 100644'] : file.status === 'removed' ? ['deleted file mode 100644'] : []),
        ...(file.previousPath ? ['similarity index 90%', `rename from ${file.previousPath}`, `rename to ${file.path}`] : []),
        ...(file.patch ? [`--- ${file.status === 'added' ? '/dev/null' : `a/${file.previousPath ?? file.path}`}`, `+++ ${file.status === 'removed' ? '/dev/null' : `b/${file.path}`}`, file.patch] : ['Binary files differ']),
      ].join('\n') + '\n').join(''))
    } else if (part === '/diffs') json(page(one.files).map((file) => ({ old_path: file.previousPath ?? file.path, new_path: file.path, new_file: file.status === 'added', deleted_file: file.status === 'removed', renamed_file: file.status === 'renamed', diff: file.patch ? `${file.patch}\n` : '' })))
    else if (part === '/approvals') json({ approved_by: one.reviews.filter((row) => row.state === 'approved').map((row) => ({ user: lab(row.user), approved_at: row.at })) })
    else if (part === '/reviewers') json([...one.requested.map((user) => ({ user: lab(user), state: 'unreviewed' })), ...one.reviews.map((row) => ({ user: lab(row.user), state: { approved: 'approved', changes_requested: 'requested_changes', commented: 'reviewed', dismissed: 'unapproved' }[row.state] }))])
    else if (part === '/draft_notes') json(one.drafts.filter((draft) => draft.user.id === me?.id).map(({ id: draft, note }) => ({ id: draft, note })))
    else if (part === '/pipelines') json([{ id: 900, sha: one.sha, status: 'failed' }])
    else if (part === '/discussions') {
      const shown = (item: StandInComment, thread?: StandInThread) => ({
        id: item.id, body: item.body, author: { ...lab(item.user), bot: item.bot ?? false }, created_at: item.created, updated_at: item.updated, system: false, resolvable: Boolean(thread), resolved: thread?.resolved ?? false,
        position: thread ? { head_sha: thread.outdated ? 'older' : one.sha, old_path: thread.path, new_path: thread.path, new_line: thread.side === 'new' ? thread.line : null, old_line: thread.side === 'old' ? thread.line : null } : null,
      })
      json(page([
        { id: 'system', notes: [{ ...shown(comment(one.author, 'changed the title')), system: true }] },
        ...one.comments.map((item) => ({ id: `d${item.id}`, notes: [shown(item)] })),
        ...one.threads.map((thread) => ({ id: thread.id, notes: thread.comments.map((item) => shown(item, thread)) })),
      ]))
    } else refuse(404)
    return true
  }

  // --- Changes -----------------------------------------------------------------------------------------------
  if (!me || call.readOnly) return refuse(403), true
  const say = (user: Person, body: string) => {
    const item = comment(user, body)
    one.comments.push(item)
    touch(one)
    return item
  }
  if (method === 'POST' && (part === '/comments' || part === '/notes')) return done(showComment(one, say(me, input.body)), 201)
  const [, noteId] = /^\/(?:discussions\/\w+\/)?notes\/(\d+)$/.exec(part) ?? []
  if (noteId) {
    const item = [...one.comments, ...one.threads.flatMap((thread) => thread.comments)].find((row) => row.id === Number(noteId))
    return item ? changeComment(one, item) : (refuse(404), true)
  }
  const [, replyTo] = /^\/comments\/(\d+)\/replies$/.exec(part) ?? []
  const [, discussion, notes] = /^\/discussions\/(\w+)(\/notes)?$/.exec(part) ?? []
  if (replyTo || discussion) {
    const thread = one.threads.find((row) => row.id === discussion || row.comments[0]?.id === Number(replyTo))
    if (!thread) return refuse(404), true
    if (method === 'PUT') thread.resolved = String(input.resolved ?? url.searchParams.get('resolved')) === 'true'
    else if (replyTo || notes) thread.comments.push(comment(me, input.body))
    touch(one)
    return done({ id: thread.comments.at(-1)!.id }, 201)
  }
  if (method === 'POST' && part === '/reviews') {
    const given = { APPROVE: 'approved', APPROVED: 'approved', REQUEST_CHANGES: 'changes_requested', COMMENT: 'commented' }[input.event as string] as StandInReview['state'] | undefined
    if (!given) return refuse(422), true
    if (me.id === one.author.id && given !== 'commented') return refuse(422), true
    const made = review(me, given, input.commit_id, input.body)
    one.reviews.push(made)
    one.requested = one.requested.filter((row) => row.id !== me.id)
    for (const item of input.comments ?? []) addThread(item.path, item.line ?? (item.new_position || item.old_position), (item.side ?? (item.new_position ? 'RIGHT' : 'LEFT')) === 'LEFT' ? 'old' : 'new', item.body, item.start_line, made.id)
    touch(one)
    return done({ id: made.id }, 200)
  }
  if (part === '/draft_notes') {
    const draft = { id: id(), user: me, note: input.note, position: input.position }
    one.drafts.push(draft)
    return done({ id: draft.id }, 201)
  }
  if (part === '/draft_notes/bulk_publish') {
    for (const draft of one.drafts) addThread(draft.position.new_path, draft.position.new_line ?? draft.position.old_line, draft.position.new_line ? 'new' : 'old', draft.note)
    one.drafts = []
    if (input.note) say(me, input.note)
    if (input.reviewer_state) one.reviews.push(review(me, input.reviewer_state === 'requested_changes' ? 'changes_requested' : 'commented', one.sha))
    touch(one)
    return done(undefined, 204)
  }
  const [, draftId] = /^\/draft_notes\/(\d+)$/.exec(part) ?? []
  if (draftId) {
    one.drafts = one.drafts.filter((draft) => draft.id !== Number(draftId))
    return done(undefined, 204)
  }
  if (part === '/approve') {
    if (input.sha && input.sha !== one.sha) return refuse(409), true
    one.reviews.push(review(me, 'approved', one.sha))
    touch(one)
    return done({}, 201)
  }
  if (!mayWrite && me.id !== one.author.id) return refuse(403), true
  if (part === '/requested_reviewers') {
    const chosen = call.people.filter(({ login }) => input.reviewers.includes(login))
    one.requested = method === 'DELETE' ? one.requested.filter((row) => !chosen.some((gone) => gone.id === row.id)) : [...one.requested, ...chosen.filter((row) => !one.requested.some((had) => had.id === row.id))]
    touch(one)
    return done({}, method === 'DELETE' ? 200 : 201)
  }
  if (part === '/labels') {
    one.labels = input.labels.map((label: string | number) => (typeof label === 'number' ? state.labels[label - 1] : label))
    touch(one)
    return done([], 200)
  }
  if (['/merge', '/merge-async'].includes(part)) {
    if (method === 'DELETE') {
      one.autoMerge = false
      return done(undefined, 204)
    }
    if (!mayWrite) return refuse(403), true
    const expected = input.sha ?? input.head_commit_id
    if (one.merged || one.state !== 'open') return refuse(405), true
    if (input.auto_merge || input.merge_when_checks_succeed) {
      one.autoMerge = true
      touch(one)
      return done(kind === 'gitlab' ? show(one) : undefined, kind === 'gitlab' ? 200 : 201)
    }
    const problem = expected !== one.sha ? 409 : one.draft || one.conflicts || state.blocked ? 405 : null
    if (part === '/merge-async') {
      if (one.draft || one.conflicts) return json({ status: 'failed', details: { message: `refused ${call.body}` } }, 400), true
      const uuid = randomBytes(8).toString('hex')
      const all = [...belowOf(one), one]
      const isReady = problem === null && all.every((row) => !row.draft && !row.conflicts)
      state.pendingMerge = { uuid, run: () => isReady && all.forEach((row) => merge(row, me)) }
      if (!state.holdMerges) state.pendingMerge.run()
      return done({ status: 'pending', details: { message: 'queued', uuid, merge_method: 'default', merge_action: 'default', expected_head_sha: expected ?? one.sha } }, 202)
    }
    if (problem) return refuse(problem), true
    merge(one, me)
    return done(kind === 'gitlab' ? show(one) : kind === 'github' ? { merged: true, sha: newSha() } : undefined, 200)
  }
  if (part === '/cancel_merge_when_pipeline_succeeds') {
    one.autoMerge = false
    return done(show(one), 201)
  }
  if (['/update-branch', '/update', '/rebase'].includes(part)) {
    if (input.expected_head_sha && input.expected_head_sha !== one.sha) return refuse(422), true
    Object.assign(one, { behind: false, sha: newSha() })
    touch(one)
    return done(kind === 'forgejo' ? undefined : {}, kind === 'forgejo' ? 200 : 202)
  }
  if (part === '' && ['PATCH', 'PUT'].includes(method)) {
    if (input.title !== undefined) {
      const isDraft = /^(Draft|WIP): /.test(input.title)
      one.title = input.title.replace(/^(Draft|WIP): /, '')
      if (kind !== 'github') one.draft = isDraft
    }
    one.body = input.body ?? input.description ?? one.body
    if (input.labels !== undefined) one.labels = typeof input.labels === 'string' ? input.labels.split(',').filter(Boolean) : input.labels
    if (input.reviewer_ids) one.requested = call.people.filter((row) => input.reviewer_ids.includes(row.id))
    const next = input.state ?? { close: 'closed', reopen: 'open' }[input.state_event as string]
    if (next) Object.assign(one, { state: next, endedBy: next === 'closed' ? me : null })
    touch(one)
    return done(show(one), kind === 'forgejo' ? 201 : 200)
  }
  refuse(404)
  return true

  // -------------------------------------------------------------------------------------------------------------
  function addThread(path: string, line: number, side: 'old' | 'new', body: string, startLine?: number, review?: number) {
    one!.threads.push({ id: `t${id()}`, path, line, startLine, side, resolved: false, outdated: false, comments: [comment(call.person!, body, { review })] })
  }

  function changeComment(pull: StandInPull, item: StandInComment) {
    if (method === 'GET') return json({ ...showComment(pull, item), author: lab(item.user), system: false }), true
    if (item.user.id !== call.person?.id || call.readOnly) return refuse(403), true
    if (method === 'DELETE') {
      pull.comments = pull.comments.filter((row) => row !== item)
      for (const thread of pull.threads) thread.comments = thread.comments.filter((row) => row !== item)
      return done(undefined, 204)
    }
    Object.assign(item, { body: input.body, updated: new Date(Date.now() + 1000).toISOString() })
    return done({}, 200)
  }

  function answerGraphQL() {
    const { query, variables } = input as { query: string; variables: any }
    const ok = (data: unknown) => (json({ data }), true)
    const no = (type: string) => (json({ data: null, errors: [{ type, message: `refused ${call.body}` }] }), true)
    const byNode = pulls.find((row) => `PR_${row.number}` === variables.pullRequestId)
    if (isMutation) {
      if (call.readOnly || !call.person) return no('FORBIDDEN')
      const answer = () => done({ data: {} })
      const thread = state.pulls.flatMap((row) => row.threads).find((row) => row.id === variables.threadId)
      if (query.includes('unresolveReviewThread') || query.includes('resolveReviewThread')) {
        if (!thread) return no('NOT_FOUND')
        thread.resolved = !query.includes('unresolveReviewThread')
        return answer()
      }
      if (!byNode) return no('NOT_FOUND')
      touch(byNode)
      if (query.includes('enablePullRequestAutoMerge')) {
        if (variables.expectedHeadOid !== byNode.sha) return no('UNPROCESSABLE')
        for (const row of [...belowOf(byNode), byNode]) row.autoMerge = true
      } else if (query.includes('disablePullRequestAutoMerge')) byNode.autoMerge = false
      else if (query.includes('convertPullRequestToDraft')) byNode.draft = true
      else if (query.includes('markPullRequestReadyForReview')) byNode.draft = false
      else return no('UNPROCESSABLE')
      return answer()
    }
    if (query.includes('node(id:')) {
      const owner = state.pulls.find((row) => row.threads.some((thread) => thread.id === variables.threadId))
      const thread = owner?.threads.find(({ id: found }) => found === variables.threadId)
      return owner ? ok({ node: { pullRequest: { id: `PR_${owner.number}` }, comments: { nodes: thread!.comments.slice(0, 1).map((item) => ({ fullDatabaseId: String(item.id) })) } } }) : no('NOT_FOUND')
    }
    const statusOf = (row: StandInPull) => (row.conflicts ? 'DIRTY' : state.blocked ? 'BLOCKED' : row.behind ? 'BEHIND' : row.checks.some((check) => check.state !== 'success') ? 'UNSTABLE' : 'CLEAN')
    const several = [...query.matchAll(/p(\d+): pullRequest/g)].map(([, number]) => pulls.find((row) => row.number === Number(number))!)
    if (several.length > 0) {
      return ok({ repository: Object.fromEntries(several.map((row) => [`p${row.number}`, { isDraft: row.draft, mergeStateStatus: statusOf(row), isMergeQueueEnabled: false }])) })
    }
    if (query.includes('RefName: $branch')) {
      const wanted = pulls.filter((row) => (query.includes('headRefName: $branch') ? row.source === variables.branch : row.target === variables.branch && row.state === 'open'))
      const nodes = wanted.map((row) => ({
        number: row.number, state: row.merged ? 'MERGED' : row.state === 'open' ? 'OPEN' : 'CLOSED', isDraft: row.draft, isInMergeQueue: row.queued ?? false, title: row.title, body: row.body,
        autoMergeRequest: row.autoMerge ? { enabledAt: row.updated } : null, headRefName: row.source, baseRefName: row.target, headRepository: { databaseId: row.repoId }, author: { databaseId: row.author.id },
      }))
      return ok({ repository: { databaseId: repo!.id, pullRequests: { pageInfo: { hasNextPage: false }, nodes } } })
    }
    const found = pulls.find((row) => row.number === variables.number)
    if (!found) return no('NOT_FOUND')
    if (query.includes('reviewThreads')) {
      return ok({
        repository: {
          databaseId: repo!.id,
          pullRequest: {
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: found.threads.map((thread) => ({
                id: thread.id, path: thread.path, line: thread.outdated ? null : thread.line, startLine: thread.startLine ?? null, diffSide: thread.side === 'old' ? 'LEFT' : 'RIGHT',
                isResolved: thread.resolved, isOutdated: thread.outdated,
                comments: { nodes: thread.comments.map((item) => ({ fullDatabaseId: String(item.id), pullRequestReview: item.review ? { fullDatabaseId: String(item.review) } : null, author: { __typename: item.bot ? 'Bot' : 'User', login: item.user.login, databaseId: item.user.id }, body: item.body, createdAt: item.created, lastEditedAt: null, authorAssociation: associationOf(item.user), url: `${web(found)}#discussion_r${item.id}` })) },
              })),
            },
          },
        },
      })
    }
    const isAuthor = call.person?.id === found.author.id
    const isOpen = found.state === 'open'
    return ok({
      repository: {
        databaseId: repo!.id, viewerPermission: mayWrite ? 'WRITE' : 'READ', viewerDefaultMergeMethod: 'MERGE', isArchived: false,
        mergeCommitAllowed: state.mergeMethods.includes('merge'), squashMergeAllowed: state.mergeMethods.includes('squash'), rebaseMergeAllowed: state.mergeMethods.includes('rebase'),
        pullRequest: {
          id: `PR_${found.number}`, headRefOid: found.sha, state: found.merged ? 'MERGED' : isOpen ? 'OPEN' : 'CLOSED', isDraft: found.draft, locked: false,
          mergeable: found.conflicts ? 'CONFLICTING' : 'MERGEABLE', mergeStateStatus: statusOf(found),
          reviewDecision: null, viewerDidAuthor: isAuthor, viewerCanUpdate: mayWrite || isAuthor, viewerCanUpdateBranch: mayWrite && found.behind,
          viewerCanEnableAutoMerge: mayWrite && state.autoMergeAllowed && state.blocked, viewerCanDisableAutoMerge: mayWrite && found.autoMerge,
          autoMergeRequest: found.autoMerge ? { enabledAt: found.updated } : null, isInMergeQueue: false, isMergeQueueEnabled: false,
          mergeTitle: `Merge pull request #${found.number}`, mergeBody: found.title, squashTitle: `${found.title} (#${found.number})`, squashBody: '',
        },
      },
    })
  }
}
