/** Acting on pull requests at GitHub, as a person. */
import { z } from 'zod'
import type { ActorClient } from '../actor.ts'
import { ApiError } from '../../http.ts'
import { ProviderError } from '../client.ts'
import type { Abilities, ActingHost, ActionKind, ActionResult, HostUser, MergeMethod, RepoRef, Stack } from '../code-host.ts'
import { graphql, ownerAndName, parsed, repoPath, requireSame } from './github-pulls.ts'

/** What the app needs for people to act through it, by what it is needed for. */
export const NEEDED_TO_ACT = { pull_requests: 'write', contents: 'write', actions: 'write' }
const PERMISSION_NAME: Record<string, string> = {
  pull_requests: 'Pull requests', contents: 'Contents', actions: 'Actions', issues: 'Issues', checks: 'Checks', statuses: 'Commit statuses', metadata: 'Metadata',
}
export const describePermission = (name: string, level: string) => `${PERMISSION_NAME[name] ?? name}: ${level === 'write' ? 'read and write' : 'read-only'}`
const RANK: Record<string, number> = { read: 1, write: 2, admin: 3 }
export const lacking = (wanted: Record<string, string>, has: Record<string, string>) =>
  Object.entries(wanted).filter(([name, level]) => (RANK[has[name]] ?? 0) < RANK[level]).map(([name]) => name)

const ABILITIES = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    databaseId isArchived viewerPermission viewerDefaultMergeMethod
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      headRefOid state isDraft locked mergeStateStatus isInMergeQueue isMergeQueueEnabled
      viewerDidAuthor viewerCanUpdate viewerCanUpdateBranch viewerCanEnableAutoMerge viewerCanDisableAutoMerge
      autoMergeRequest { enabledAt }
      mergeTitle: viewerMergeHeadlineText(mergeType: MERGE) mergeBody: viewerMergeBodyText(mergeType: MERGE)
      squashTitle: viewerMergeHeadlineText(mergeType: SQUASH) squashBody: viewerMergeBodyText(mergeType: SQUASH)
    }
  }
}`

const answer = z.object({
  repository: z.object({
    databaseId: z.number(),
    isArchived: z.boolean(),
    viewerPermission: z.string().nullish(),
    viewerDefaultMergeMethod: z.string(),
    mergeCommitAllowed: z.boolean(),
    squashMergeAllowed: z.boolean(),
    rebaseMergeAllowed: z.boolean(),
    pullRequest: z.object({
      headRefOid: z.string(),
      state: z.string(),
      isDraft: z.boolean(),
      locked: z.boolean(),
      mergeStateStatus: z.string(),
      isInMergeQueue: z.boolean(),
      isMergeQueueEnabled: z.boolean(),
      viewerDidAuthor: z.boolean(),
      viewerCanUpdate: z.boolean(),
      viewerCanUpdateBranch: z.boolean(),
      viewerCanEnableAutoMerge: z.boolean(),
      viewerCanDisableAutoMerge: z.boolean(),
      autoMergeRequest: z.unknown(),
      mergeTitle: z.string(),
      mergeBody: z.string(),
      squashTitle: z.string(),
      squashBody: z.string(),
    }),
  }),
})

/** Why GitHub would not merge it now. Checks that are not required (UNSTABLE) do not stop it. */
const BLOCKED: Record<string, string> = {
  DIRTY: 'It has conflicts with its target branch.',
  BLOCKED: 'A required review or check is still missing.',
  BEHIND: 'Its branch has to be updated first.',
  UNKNOWN: 'GitHub is still working out whether it can be merged. Try again in a moment.',
}

/** The same for every pull request that would be merged. A merge queue waits for what is missing by itself. */
const whyNot = ({ isDraft, mergeStateStatus }: { isDraft: boolean; mergeStateStatus: string }, hasQueue: boolean) =>
  isDraft ? 'It is still a draft.' : hasQueue && mergeStateStatus !== 'DIRTY' ? null : (BLOCKED[mergeStateStatus] ?? null)

export const githubActions: ActingHost = {
  async abilities(actor, repo, number, granted) {
    const [data, { layers, problem: stackProblem }] = await Promise.all([
      graphql(actor, answer, ABILITIES, { ...ownerAndName(repo), number }),
      describeStack(actor, repo, number),
    ])
    // A pasted token cannot be asked what it may do, so its first refusal has to say it.
    const names = granted ? lacking(NEEDED_TO_ACT, granted) : []
    requireSame(actor, repo, data.repository.databaseId)
    const { pullRequest: pull, viewerPermission, ...repository } = data.repository
    const mayTriage = ['TRIAGE', 'WRITE', 'MAINTAIN', 'ADMIN'].includes(viewerPermission ?? '')
    const mayWrite = ['WRITE', 'MAINTAIN', 'ADMIN'].includes(viewerPermission ?? '')
    const isOpen = pull.state === 'OPEN'
    // The bottom one is aimed at the branch they all end up in, so it knows best whether that has a queue.
    const hasQueue = pull.isMergeQueueEnabled || (layers?.below.some((layer) => layer.isMergeQueueEnabled) ?? false)
    const stack: Abilities['stack'] = layers && {
      base: layers.base,
      below: layers.below.map(({ isMergeQueueEnabled: _, mergeStateStatus, ...layer }) => ({
        ...layer,
        reason: whyNot({ ...layer, mergeStateStatus }, hasQueue),
        note: mergeStateStatus === 'UNSTABLE' ? 'A check that is not required has not passed.' : null,
      })),
    }
    const can: Abilities['can'] = {}
    const offer = (kinds: ActionKind[], when: boolean, reason: string | null = null) => {
      if (when) for (const kind of kinds) can[kind] = { reason }
    }

    if (!repository.isArchived && !names.includes('pull_requests')) {
      const talk = !pull.locked || mayWrite
      offer(['comment', 'edit_comment', 'delete_comment', 'review', 'reply'], talk)
      offer(['approve', 'request_changes'], talk && isOpen && !pull.viewerDidAuthor)
      offer(['resolve'], mayWrite || pull.viewerDidAuthor)
      offer(['request_reviewers'], isOpen && mayTriage)
      offer(['labels'], mayTriage)
      offer(['edit'], pull.viewerCanUpdate)
      offer([pull.isDraft ? 'ready' : 'draft'], isOpen && (mayWrite || pull.viewerDidAuthor))
      offer(['close'], isOpen && pull.viewerCanUpdate)
      offer(['reopen'], pull.state === 'CLOSED' && pull.viewerCanUpdate)
      const noContents = names.includes('contents') ? 'The GitHub App may not merge here yet: it needs access to contents.' : null
      const waiting = stack?.below.find(({ reason }) => reason !== null)
      const state = whyNot(pull, hasQueue) ?? (waiting ? `#${waiting.number} would be merged too, and is not ready: ${waiting.reason}` : null)
      offer(['merge'], isOpen && mayWrite && !pull.isInMergeQueue, noContents ?? stackProblem ?? state)
      offer(['enable_auto_merge'], isOpen && mayWrite && pull.viewerCanEnableAutoMerge && !pull.autoMergeRequest, noContents ?? stackProblem)
      offer(['disable_auto_merge'], isOpen && Boolean(pull.autoMergeRequest) && (mayWrite || pull.viewerCanDisableAutoMerge), noContents)
      offer(['update_branch'], isOpen && pull.viewerCanUpdateBranch, noContents)
      offer(['rerun_checks'], mayWrite, names.includes('actions') ? 'The GitHub App may not re-run checks here yet: it needs access to Actions.' : null)
    }
    const methods: Abilities['mergeMethods'] = hasQueue
      ? [{ method: 'queue', title: '', message: '' }]
      : [
          ...(repository.mergeCommitAllowed ? [{ method: 'merge' as MergeMethod, title: pull.mergeTitle, message: pull.mergeBody }] : []),
          ...(repository.squashMergeAllowed ? [{ method: 'squash' as MergeMethod, title: pull.squashTitle, message: pull.squashBody }] : []),
          ...(repository.rebaseMergeAllowed ? [{ method: 'rebase' as MergeMethod, title: '', message: '' }] : []),
        ]
    const usual = repository.viewerDefaultMergeMethod.toLowerCase()
    return {
      headSha: pull.headRefOid,
      can,
      elsewhere: [],
      mergeMethods: methods.sort((a, b) => Number(b.method === usual) - Number(a.method === usual)),
      stack,
      missing: names.length > 0 ? { permissions: names.map((name) => describePermission(name, 'write')), who: 'account' } : null,
      multiLine: true,
    }
  },

  async act(actor, repo, number, action, headSha) {
    const path = `${repoPath(repo)}/pulls/${number}`
    const done = { result: 'done' as const }
    const send = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', address: string, json?: object) => actor.api(address, { method, json })
    const change = (json: object) => send('PATCH', path, json)
    switch (action.kind) {
      case 'comment':
        await send('POST', `${repoPath(repo)}/issues/${number}/comments`, { body: action.body })
        return done
      case 'edit_comment':
      case 'delete_comment': {
        const address = await ownComment(actor, repo, number, action.commentId)
        await (action.kind === 'delete_comment' ? send('DELETE', address) : send('PATCH', address, { body: action.body }))
        return done
      }
      case 'review':
        await send('POST', `${path}/reviews`, {
          commit_id: headSha,
          body: action.body,
          event: { comment: 'COMMENT', approve: 'APPROVE', request_changes: 'REQUEST_CHANGES' }[action.verdict],
          comments: action.comments.map((comment) => ({
            path: comment.path,
            body: comment.body,
            line: comment.line,
            side: comment.side === 'old' ? 'LEFT' : 'RIGHT',
            ...(comment.startLine ? { start_line: comment.startLine, start_side: comment.side === 'old' ? 'LEFT' : 'RIGHT' } : {}),
          })),
        })
        return done
      case 'reply': {
        const { firstComment } = await threadOf(actor, repo, number, action.threadId)
        await send('POST', `${path}/comments/${firstComment}/replies`, { body: action.body })
        return done
      }
      case 'resolve':
        await threadOf(actor, repo, number, action.threadId)
        await mutate(actor, action.resolved ? 'resolveReviewThread' : 'unresolveReviewThread', { threadId: action.threadId }, 'threadId: ID!')
        return done
      case 'request_reviewers':
        if (action.add.length > 0) await send('POST', `${path}/requested_reviewers`, asReviewers(action.add))
        if (action.remove.length > 0) await send('DELETE', `${path}/requested_reviewers`, asReviewers(action.remove))
        return done
      case 'merge':
        return mergeNow(actor, path, action, headSha)
      case 'enable_auto_merge': {
        const mergeMethod = action.method === 'queue' ? 'MERGE' : action.method.toUpperCase()
        const variables = { pullRequestId: await nodeIdOf(actor, repo, number), expectedHeadOid: headSha, mergeMethod, commitHeadline: action.title || null, commitBody: action.message || null }
        await mutate(actor, 'enablePullRequestAutoMerge', variables, 'pullRequestId: ID!, $expectedHeadOid: GitObjectID, $mergeMethod: PullRequestMergeMethod, $commitHeadline: String, $commitBody: String')
        return done
      }
      case 'disable_auto_merge':
      case 'draft':
      case 'ready': {
        const name = { disable_auto_merge: 'disablePullRequestAutoMerge', draft: 'convertPullRequestToDraft', ready: 'markPullRequestReadyForReview' }[action.kind]
        await mutate(actor, name, { pullRequestId: await nodeIdOf(actor, repo, number) }, 'pullRequestId: ID!')
        return done
      }
      case 'update_branch':
        await send('PUT', `${path}/update-branch`, { expected_head_sha: headSha })
        return done
      case 'close':
      case 'reopen':
        await change({ state: action.kind === 'close' ? 'closed' : 'open' })
        return done
      case 'edit':
        await change({ title: action.title, body: action.description })
        return done
      case 'labels':
        await send('PUT', `${repoPath(repo)}/issues/${number}/labels`, { labels: action.labels })
        return done
      case 'rerun_checks':
        return rerun(actor, repo, headSha)
    }
  },

  stack: readStack,

  async outcome(actor, repo, number, hostRef) {
    const { data } = await actor.api(`${repoPath(repo)}/pulls/${number}/merge-async/${encodeURIComponent(hostRef)}`)
    const { status } = parsed(actor, mergeAnswer, data)
    return status === 'enqueued' ? 'queued' : status
  },

  async open(actor, repo, { title, description, source, target, draft }) {
    const { data } = await actor.api(`${repoPath(repo)}/pulls`, { method: 'POST', json: { title, body: description, head: source, base: target, draft } })
    return parsed(actor, z.object({ number: z.number() }), data).number
  },
}

const stackUnclear = (actor: ActorClient) =>
  new ApiError(409, 'refused', `Sprout cannot tell which other pull requests of its stack ${actor.provider.name} would merge too. Merge it there instead.`)

/**
 * GitHub merges "all open downstack pull requests" along with the one it is asked to merge, and
 * auto-merge covers them too. Its answer is only believed if every open one really is built on the one
 * below it, down to the branch of the stack. If not, nobody could be told for certain what they merge.
 */
async function readStack(actor: ActorClient, repo: RepoRef, number: number): Promise<Stack | null> {
  const path = `${repoPath(repo)}/stacks`
  const found = await actor.request(`${actor.apiUrl}${path}?pull_request=${number}`)
  if (found.status === 404) {
    // An Enterprise Server that has no stacks yet, unless the pull request says that it is in one.
    const { data } = await actor.api(`${repoPath(repo)}/pulls/${number}`)
    if (parsed(actor, z.object({ stack: z.unknown().optional() }), data).stack) throw stackUnclear(actor)
    return null
  }
  const rows = found.status === 200 ? stackList.safeParse(found.data).data : undefined
  if (!rows) {
    const problem = found.status === 200 ? actor.unexpected() : actor.failure(found)
    // Being told to wait, or that the sign-in has ended, is about everything, so ask nothing more.
    if (problem.kind === 'unavailable' && !problem.retryAt && (await hasNothingBelow(actor, repo, number))) return null
    throw problem
  }
  const listed = rows
  const mine = listed.filter((one) => one.pull_requests.some((layer) => layer.number === number))
  if (mine.length === 0) return null
  if (mine.length > 1) throw stackUnclear(actor)

  const { base, pull_requests: layers } = parsed(actor, stackAnswer, (await actor.api(`${path}/${mine[0].number}`)).data)
  for (const layer of layers) requireSame(actor, repo, layer.base.repo.id)
  const at = layers.findIndex((layer) => layer.number === number)
  const open = layers.slice(0, at + 1).filter(({ state }) => state === 'open')
  const isChain = open.every((layer, index) => layer.base.ref === (index === 0 ? base.ref : open[index - 1].head.ref))
  if (at === -1 || !isChain) throw stackUnclear(actor)
  const below = open.filter((layer) => layer.number !== number).reverse()
  if (below.length === 0) return null
  return {
    base: base.ref,
    below: below.map((layer) => ({ number: layer.number, title: layer.title, url: actor.ownUrl(layer.html_url), headSha: layer.head.sha, isDraft: layer.draft })),
  }
}

/**
 * For when the stacks cannot be read: whether this one certainly has nothing below it, so that an
 * ordinary merge does not have to wait. Either GitHub says that it is the bottom one, or it is in no
 * stack and its target is not the branch of another pull request, which every layer but the bottom
 * one needs. A target that is the default branch would not prove it: a stack can end in any branch,
 * so the default branch can itself be the branch of a layer. Anything unclear counts as no.
 */
async function hasNothingBelow(actor: ActorClient, repo: RepoRef, number: number) {
  try {
    const pull = parsed(
      actor,
      z.object({ stack: z.object({ position: z.number().optional() }).nullish(), base: z.object({ ref: z.string(), repo: z.object({ id: z.number() }) }) }),
      (await actor.api(`${repoPath(repo)}/pulls/${number}`)).data,
    )
    requireSame(actor, repo, pull.base.repo.id)
    if (pull.stack) return pull.stack.position === 1
    const query = { state: 'all', head: `${ownerAndName(repo).owner}:${pull.base.ref}`, per_page: 100 }
    const { data } = await actor.api(`${repoPath(repo)}/pulls`, { query })
    const from = parsed(actor, z.array(z.object({ merged_at: z.string().nullable() })), data)
    // Stacks merge from the bottom up, so nothing is left below a merged one. Below a closed one there could be.
    return from.length < 100 && from.every(({ merged_at }) => merged_at !== null)
  } catch (error) {
    if (!(error instanceof ProviderError) || error.kind === 'rejected') throw error
    return false
  }
}

const stackList = z.array(z.object({ number: z.number(), pull_requests: z.array(z.object({ number: z.number() })) }))

/** Bottom first. */
const stackAnswer = z.object({
  base: z.object({ ref: z.string() }),
  pull_requests: z.array(
    z.object({
      number: z.number(),
      title: z.string(),
      html_url: z.string(),
      state: z.string(),
      draft: z.boolean(),
      head: z.object({ ref: z.string(), sha: z.string() }),
      base: z.object({ ref: z.string(), repo: z.object({ id: z.number() }) }),
    }),
  ),
})

const layerState = z.object({ isDraft: z.boolean(), mergeStateStatus: z.string(), isMergeQueueEnabled: z.boolean() })

/** The stack with how each one stands, for the page. A failure only stops merging, not everything else there. */
async function describeStack(actor: ActorClient, repo: RepoRef, number: number) {
  try {
    const stack = await readStack(actor, repo, number)
    if (!stack) return { layers: null, problem: null }
    const fields = stack.below.map((layer) => `p${layer.number}: pullRequest(number: ${layer.number}) { isDraft mergeStateStatus isMergeQueueEnabled }`)
    const { repository } = await graphql(
      actor,
      z.object({ repository: z.record(z.string(), layerState) }),
      `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(' ')} } }`,
      ownerAndName(repo),
    )
    const below = stack.below.map((layer) => {
      const state = repository[`p${layer.number}`]
      if (!state) throw actor.unexpected()
      return { ...layer, ...state }
    })
    return { layers: { base: stack.base, below }, problem: null }
  } catch (error) {
    if (error instanceof ApiError) return { layers: null, problem: error.message }
    if (!(error instanceof ProviderError) || error.kind === 'rejected') throw error
    return { layers: null, problem: `${actor.provider.name} did not say whether other pull requests would be merged too. Try again in a moment.` }
  }
}

/** Names of the form "team:7" are teams, which GitHub wants apart. Sprout does not ask teams, so they are left alone. */
const asReviewers = (people: HostUser[]) => ({ reviewers: people.filter(({ id }) => !id.startsWith('team:')).map(({ name }) => name) })

const mutate = (actor: ActorClient, name: string, variables: object, declared: string) => {
  const input = Object.keys(variables).map((key) => `${key}: $${key}`).join(', ')
  return graphql(actor, z.unknown(), `mutation($${declared}) { ${name}(input: { ${input} }) { clientMutationId } }`, variables, true)
}

async function nodeIdOf(actor: ActorClient, repo: RepoRef, number: number) {
  const { data } = await actor.api(`${repoPath(repo)}/pulls/${number}`)
  return parsed(actor, z.object({ node_id: z.string() }), data).node_id
}

export const notYours = () => new ApiError(403, 'refused', 'Only comments you wrote yourself can be changed here.')
export const gone = (actor: ActorClient) => new ProviderError('unavailable', `${actor.provider.name} answered with an error (404).`, 404)

/** The address of a comment, once it is certain that it is this person's own, and on this pull request. */
async function ownComment(actor: ActorClient, repo: RepoRef, number: number, commentId: string) {
  const [, kind, id] = /^(issue|review):(\d+)$/.exec(commentId) ?? []
  if (!id) throw gone(actor)
  const address = `${repoPath(repo)}/${kind === 'issue' ? 'issues' : 'pulls'}/comments/${id}`
  const row = parsed(
    actor,
    z.object({ user: z.object({ id: z.number() }).nullish(), issue_url: z.string().optional(), pull_request_url: z.string().optional() }),
    (await actor.api(address)).data,
  )
  const parent = kind === 'issue' ? row.issue_url : row.pull_request_url
  if (!parent?.endsWith(`/${kind === 'issue' ? 'issues' : 'pulls'}/${number}`)) throw gone(actor)
  if (String(row.user?.id) !== actor.account.id) throw notYours()
  return address
}

/** Threads are found by an id that covers all of GitHub, so make sure this one is on this pull request. */
async function threadOf(actor: ActorClient, repo: RepoRef, number: number, threadId: string) {
  const [{ node }, nodeId] = await Promise.all([
    graphql(
      actor,
      z.object({
        node: z.object({
          pullRequest: z.object({ id: z.string() }).optional(),
          comments: z.object({ nodes: z.array(z.object({ fullDatabaseId: z.union([z.string(), z.number()]) })) }).optional(),
        }).nullable(),
      }),
      'query($threadId: ID!) { node(id: $threadId) { ... on PullRequestReviewThread { pullRequest { id } comments(first: 1) { nodes { fullDatabaseId } } } } }',
      { threadId },
    ),
    nodeIdOf(actor, repo, number),
  ])
  const firstComment = node?.comments?.nodes[0]?.fullDatabaseId
  if (node?.pullRequest?.id !== nodeId || firstComment === undefined) throw gone(actor)
  return { firstComment }
}

const mergeAnswer = z.object({
  status: z.enum(['pending', 'merged', 'enqueued', 'failed']),
  details: z.object({ uuid: z.string().optional() }).nullish(),
})

/**
 * Merges in the background, as GitHub recommends. Rules are never bypassed: `bypass_rules` exists
 * and is deliberately not sent, even for those who could use it.
 */
async function mergeNow(actor: ActorClient, path: string, { method, title, message, stack }: { method: MergeMethod; title?: string; message?: string; stack?: object }, sha: string): Promise<ActionResult> {
  const text = { ...(title ? { commit_title: title } : {}), ...(message !== undefined && method !== 'rebase' ? { commit_message: message } : {}) }
  const how = method === 'queue' ? { merge_action: 'merge_queue' } : { merge_method: method, ...text }
  const response = await actor.request(`${actor.apiUrl}${path}/merge-async`, { method: 'PUT', json: { sha, ...how } })
  if (response.status === 404 && method !== 'queue' && !stack) {
    // An Enterprise Server that does not have it yet. The pull request itself has just been read.
    // Not for a stack, which GitHub only merges in the background.
    await actor.api(`${path}/merge`, { method: 'PUT', json: { sha, merge_method: method, ...text } })
    return { result: 'done' }
  }
  if (![200, 202].includes(response.status)) throw actor.failure(response)
  const { status, details } = parsed(actor, mergeAnswer, response.data)
  if (status === 'failed') throw new ProviderError('unavailable', 'GitHub could not merge it.', 409)
  if (status === 'pending' && details?.uuid) return { result: 'pending', hostRef: details.uuid }
  return { result: 'done', ...(status === 'enqueued' ? { message: 'It is in the merge queue.' } : {}) }
}

/** Runs the failed jobs of GitHub Actions again. Other systems' checks can only be re-run where they came from. */
async function rerun(actor: ActorClient, repo: RepoRef, headSha: string): Promise<ActionResult> {
  const { data } = await actor.api(`${repoPath(repo)}/actions/runs`, { query: { head_sha: headSha, per_page: 100 } })
  const { workflow_runs: runs } = parsed(
    actor,
    z.object({ workflow_runs: z.array(z.object({ id: z.number(), status: z.string().nullish(), conclusion: z.string().nullish() })) }),
    data,
  )
  const failed = runs.filter(({ status, conclusion }) => status === 'completed' && ['failure', 'cancelled', 'timed_out'].includes(conclusion ?? '')).slice(0, 20)
  if (failed.length === 0) {
    throw new ApiError(400, 'refused', 'There are no failed GitHub Actions jobs to run again. Other checks are re-run where they came from.')
  }
  for (const { id } of failed) await actor.api(`${repoPath(repo)}/actions/runs/${id}/rerun-failed-jobs`, { method: 'POST' })
  return { result: 'done' }
}
