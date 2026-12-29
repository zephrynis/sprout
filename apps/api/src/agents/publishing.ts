/**
 * What the API decides when an agent asks to publish, and the draft pull requests afterwards. See
 * docs/agents-design.md, section 6, and docs/agents-publishing.md for how the parts fit together.
 *
 * The request is hostile. What it is compared with comes from Sprout's own records and from the code
 * host, read just now. Nothing here can merge, approve, or mark a pull request ready.
 */
import { randomUUID } from 'node:crypto'
import type { ActorClient } from '../connections/actor.ts'
import { type ProviderClient, ProviderError } from '../connections/client.ts'
import type { RepoRef } from '../connections/code-host.ts'
import type { AgentPull, PublishingHost } from '../connections/providers/github-publishing.ts'
import { isProven, notProven } from './provider-trial.ts'

/** As the runner passes it on. Its shape has been checked, and nothing else. */
export interface PublishRequest {
  repository: string
  /** From the bottom of the stack to the top. */
  branches: { name: string; commit: string; title: string; description: string }[]
}

export interface RunBranch {
  name: string
  /** The branch it is on top of. Null: the starting branch. */
  below: string | null
  /** Where Sprout last knew it: as pushed, or as fetched by a sync since. */
  commit: string
  /** Someone else has changed it, at any time. */
  changedByOthers: boolean
  /** An earlier run made it, so this one adds to it, never rewrites it, and leaves the text of its pull request alone. */
  takenOver: boolean
  pullNumber: number | null
  /** Saved by `pullStarting` before Sprout first asked for a draft. Null: it never has, so any that is there is not the run's. */
  pullAttempt: string | null
}

/** Everything about the run that the decision depends on, read from the database just before. */
export interface RunFacts {
  /** It is going on, was not stopped, and its permission to push has not ended. */
  isActive: boolean
  /** The starter is still a member, and agents are still on in the workspace. */
  isPermitted: boolean
  /**
   * An earlier push was started, and it is not known how it ended: `started` was called, and after it
   * neither `pushed` nor a `refused` that ends it. Only a person can settle that. See `settlePush`.
   */
  hasUnclearPush: boolean
  /** The workspace still shows the repository, the run opened it, and no owner has excluded it. */
  isRepositoryAllowed: boolean
  /** The name the run opened it under. */
  repository: string
  /** Such as `sprout/spr-57-k3f9`. */
  prefix: string
  startingBranch: string
  startingCommit: string
  /** The run has been allowed to open a private repository, at any time. */
  openedPrivate: boolean
  allowPrivateToPublic: boolean
  allowWorkflowChanges: boolean
  committerEmail: string
  /** The run's branches in this repository. */
  branches: RunBranch[]
  /** For a run that goes on with a pull request: that one, which is all it may publish to. */
  continues: { branch: string; pullNumber: number } | null
}

/** What the runner's `publish` takes. The same as `AllowedPush` in apps/runner/src/input.ts. */
export interface AllowedPush {
  repository: string
  url: string
  prefix: string
  branches: {
    name: string
    commit: string
    expected: string | null
    mayRewrite: boolean
    above: { name: string; commit: string; base: string | null }[]
  }[]
  startingBranch: string
  startingCommit: string
  committerEmail: string
  allowWorkflowChanges: boolean
  token: string
}

export type PushResult =
  | { result: 'pushed'; branches: { name: string; before: string | null; after: string; rewritten: boolean }[] }
  | { result: 'refused'; reason: string }
  | { result: 'unknown' }

/** Written for the agent, and shown in the log. */
export class PublishRefusal extends Error {
  /** Branches that someone else has moved. From now on they may only be added to. */
  readonly changed: string[]

  constructor(message: string, changed: string[] = []) {
    super(message)
    this.changed = changed
  }
}

/** The address GitHub gives everyone, which hides their real one. The agent's commits have it as committer. */
export const committerEmail = (account: { id: string; name: string }, baseUrl: string) =>
  `${account.id}+${account.name}@users.noreply.${new URL(baseUrl).hostname}`

export const unclearMessage =
  'It is not known whether an earlier push arrived, or whether what is on the code host now is from this run. A person has to look at the branches before anything else can be published.'

/** For the agent, when its commits arrived and nothing could be done about their pull requests. */
export const pushedOnly = (why: string) => ({ ok: true, message: `Pushed, but the pull requests could not be opened or updated. ${why}` })

/** What can be said without asking the code host. */
export function checkRequest(facts: RunFacts, request: PublishRequest) {
  if (!facts.isActive) throw new PublishRefusal('This run has ended, so nothing more can be published.')
  if (!facts.isPermitted) throw new PublishRefusal('The person who started this run may no longer let agents work here.')
  if (facts.hasUnclearPush) throw new PublishRefusal(unclearMessage)
  if (!facts.isRepositoryAllowed || request.repository !== facts.repository) {
    throw new PublishRefusal(`This run cannot publish to ${request.repository}.`)
  }
  const outside = request.branches.find(({ name }) => !name.startsWith(`${facts.prefix}/`))
  if (outside) throw new PublishRefusal(`${outside.name} is not one of this run's branches. Their names start with ${facts.prefix}/.`)
  const other = facts.continues && request.branches.find(({ name }) => name !== facts.continues!.branch)
  if (other) {
    const { branch, pullNumber } = facts.continues!
    throw new PublishRefusal(`This run goes on with pull request #${pullNumber}, so it can only publish to ${branch}, not to ${other.name}. Put your commits on that branch.`)
  }
  for (const [i, { name }] of request.branches.entries()) {
    const wrong = request.branches.slice(0, i).find((lower) => isOnTopOf(facts, lower.name, name))
    if (wrong) throw new PublishRefusal(`${wrong.name} is on top of ${name}. Name the branches from the bottom to the top.`)
  }
}

const recorded = ({ branches }: RunFacts, name: string) => branches.find((branch) => branch.name === name)

/** `layers`: how the request wants them, where that is not what is recorded. */
function isOnTopOf(facts: RunFacts, upper: string, lower: string, layers = new Map<string, string | null>()) {
  const below = (name: string) => (layers.has(name) ? layers.get(name)! : (recorded(facts, name)?.below ?? null))
  const seen = new Set<string>()
  let at = below(upper)
  while (at !== null && !seen.has(at)) {
    if (at === lower) return true
    seen.add(at)
    at = below(at)
  }
  return false
}

/**
 * Whether this is the branch of the pull request that a person sent the agent back to. They were told that a
 * pull request into another repository would get the commits too, which Sprout cannot check.
 */
const isContinued = (facts: RunFacts, name: string) => facts.continues?.branch === name && recorded(facts, name)?.takenOver === true

/** Which branch each requested one is on top of, once this is done. Null: the starting branch. */
export function layersOf(facts: RunFacts, request: PublishRequest) {
  return new Map(
    request.branches.map(({ name }, i) => {
      const before = i > 0 ? request.branches[i - 1].name : null
      const known = recorded(facts, name)
      // There can be another one in between, which the agent left out because it does not change.
      const isBetween = known?.below && before && known.below !== before && isOnTopOf(facts, known.below, before)
      return [name, before === null || isBetween ? (known?.below ?? null) : before] as const
    }),
  )
}

type Repository = Awaited<ReturnType<PublishingHost['repository']>>

/**
 * Why agents publish nothing at all to a repository, not even a draft for commits that are pushed already,
 * or null.
 *
 * - Only to public ones, as long as nobody has tried all of this with the real GitHub (see `provider-trial.ts`).
 * - Only confirmed originals. See `refuseThere` for the extra restriction where there are forks of it.
 */
export function whyNotThere({ name, isSurelyPublic, original, forkCount }: Repository): string | null {
  if (!isSurelyPublic) return `${name} is not public, or GitHub does not say that it is. Agents publish only to public repositories.`
  if (!original || forkCount === undefined) return `${name} is a fork or GitHub did not confirm its fork status and count.`
  return null
}

/**
 * `forksAllowed`: nothing depends on whether there are pull requests into forks. Either the branch is new, so
 * there can be none from it yet, or the starter was told about them. See `isContinued`.
 */
function refuseThere(repository: Repository, forksAllowed: boolean) {
  const why = whyNotThere(repository)
  if (why) throw new PublishRefusal(why)
  if (!forksAllowed && repository.forkCount !== 0) {
    throw new PublishRefusal(`${repository.name} has forks. Sprout cannot check for pull requests into other repositories. Publish only to fresh branch names under this run's prefix.`)
  }
}

/** Whether Sprout may write anything to this repository now. Asked again before each write. */
async function checkRepository(host: PublishingHost, client: ProviderClient, repo: RepoRef, facts: RunFacts, forksAllowed: boolean) {
  const repository = await host.repository(client, repo)
  const { name, canWrite, isPublic } = repository
  if (!canWrite) throw new PublishRefusal(`The person who started this run cannot change ${name}.`)
  if (isPublic && facts.openedPrivate && !facts.allowPrivateToPublic) {
    throw new PublishRefusal(`${name} is public, and this run has opened a private repository. This workspace does not allow publishing from one to the other.`)
  }
  refuseThere(repository, forksAllowed)
  return repository
}

/**
 * A run may rewrite its own branches, but people can make one of them the repository's default branch at
 * any time. The commit it is at does not show that, so it is asked for anew before every push.
 */
function refuseDefault({ name, defaultBranch }: Repository, branches: string[]) {
  if (!defaultBranch) throw new PublishRefusal(`GitHub does not say which branch of ${name} is the default one, so nothing can be published there.`)
  if (branches.includes(defaultBranch)) {
    throw new PublishRefusal(`${defaultBranch} is now the default branch of ${name}. Agents never push to that one.`)
  }
}

/**
 * The same for a branch that an earlier run made, before anything is added to it, and for one that people
 * protected since. The starter may be let past such rules, so GitHub's own refusal is not enough. Asked
 * before a follow-up starts and again before each of its pushes.
 */
export async function refuseGuarded(host: PublishingHost, client: ProviderClient, repo: RepoRef, branch: string) {
  const repository = await host.repository(client, repo)
  refuseDefault(repository, [branch])
  if (await host.isProtected(client, repo, branch)) {
    throw new PublishRefusal(`${branch} is protected in ${repository.name}. Agents never push to a protected branch.`)
  }
}

/**
 * A pull request that contains the branch and that people or automation have taken over: from the
 * branch itself, or from any branch on top of it, whoever opened it. A merge that is under way needs no
 * check of its own, because drafts cannot be merged.
 *
 * Throws if it cannot promise to have seen all of them in this repository. A pull request can also go into
 * another one, but only into a fork of this one, as this one is no fork itself. GitHub documents no way to find
 * those reliably. So this is for a follow-up, where the person who starts it is told so.
 */
export async function findFrozen(
  host: PublishingHost,
  client: ProviderClient,
  repo: RepoRef,
  branch: string,
  /** The number of one that is not looked for. */
  except: number | null = null,
): Promise<AgentPull | null> {
  return scanFrozen(host, client, repo, true, branch, except)
}

// A new ref with a create-only lease cannot already feed a pull request into another repo.
async function scanFrozen(host: PublishingHost, client: ProviderClient, repo: RepoRef, forksAllowed: boolean, branch: string, except: number | null = null): Promise<AgentPull | null> {
  refuseThere(await host.repository(client, repo), forksAllowed)
  return scanLocalPulls(host, client, repo, branch, except)
}

async function scanLocalPulls(host: PublishingHost, client: ProviderClient, repo: RepoRef, branch: string, except: number | null = null): Promise<AgentPull | null> {
  const seen = new Set<string>()
  const waiting = [branch]
  const isFrozen = (pull: AgentPull) => pull.number !== except && pull.state === 'open' && (!pull.isDraft || pull.autoMerge || pull.isQueued)
  while (waiting.length > 0) {
    const name = waiting.pop()!
    if (seen.has(name)) continue
    seen.add(name)
    if (seen.size > 100) throw new PublishRefusal(`Too many pull requests are on top of ${branch} to look at them all.`)
    const from = (await host.pullsFrom(client, repo, name)).filter(({ sourceRepositoryId }) => sourceRepositoryId === repo.hostId)
    const into = await host.pullsInto(client, repo, name)
    const frozen = [...from, ...into].find(isFrozen)
    if (frozen) return frozen
    // A fork's branch of the same name is another branch.
    waiting.push(...into.filter(({ sourceRepositoryId }) => sourceRepositoryId === repo.hostId).map(({ source }) => source))
  }
  return null
}

const whyFrozen = ({ number, isDraft, isQueued }: AgentPull) =>
  `Pull request #${number} ${!isDraft ? 'is no longer a draft' : isQueued ? 'is in a merge queue' : 'is set to merge by itself'}. A person has to make it a draft again, and turn off automatic merging, before you can go on.`

/** See `refuseThere`. */
const forksAllowedFor = (facts: RunFacts, name: string) => (facts.continues ? isContinued(facts, name) : !recorded(facts, name))
const forksAllowedForAll = (facts: RunFacts, request: PublishRequest) => request.branches.every(({ name }) => forksAllowedFor(facts, name))

/** Compares the request with how things are on the code host now, and writes down exactly what may move. */
export async function decidePush(
  host: PublishingHost,
  client: ProviderClient,
  repo: RepoRef,
  facts: RunFacts,
  request: PublishRequest,
): Promise<Omit<AllowedPush, 'token'>> {
  checkRequest(facts, request)
  await checkRepository(host, client, repo, facts, forksAllowedForAll(facts, request))

  const changed: string[] = []
  for (const branch of request.branches) {
    const known = recorded(facts, branch.name)
    const now = await host.branchCommit(client, repo, branch.name)
    if (!known && now !== null) throw new PublishRefusal(`${branch.name} already exists, and this run did not create it. Choose another name.`)
    if (known && now !== known.commit) changed.push(branch.name)
  }
  if (changed.length > 0) throw new PublishRefusal(`Someone else has changed ${changed.join(' and ')}. Sync first.`, changed)

  if (facts.continues) {
    const { branch, pullNumber } = facts.continues
    const pull = (await host.pullsFrom(client, repo, branch)).find(({ number, sourceRepositoryId }) => number === pullNumber && sourceRepositoryId === repo.hostId)
    if (pull?.state !== 'open') throw new PublishRefusal(`Pull request #${pullNumber} is ${pull?.state ?? 'no longer there'}, so nothing is added to it any more.`)
  }
  // Last, so that as little time as possible passes before the push.
  for (const branch of request.branches) {
    if (recorded(facts, branch.name)?.commit === branch.commit) continue
    const frozen = await scanFrozen(host, client, repo, forksAllowedFor(facts, branch.name), branch.name)
    if (frozen) throw new PublishRefusal(whyFrozen(frozen))
  }
  if (facts.continues) await refuseGuarded(host, client, repo, facts.continues.branch)
  // Read again, because all of that took time. The runner looks once more right before it pushes.
  const repository = await checkRepository(host, client, repo, facts, forksAllowedForAll(facts, request))
  refuseDefault(repository, request.branches.map(({ name }) => name))

  const layers = layersOf(facts, request)
  return {
    repository: facts.repository,
    url: host.gitUrl(client, repository.name),
    prefix: facts.prefix,
    branches: request.branches.map(({ name, commit }) => {
      const known = recorded(facts, name)
      return {
        name,
        commit,
        expected: known?.commit ?? null,
        mayRewrite: !known?.changedByOthers && !known?.takenOver,
        // Also the ones that only this request puts there: a new layer must not take commits from the one it goes under.
        above: facts.branches
          .filter((other) => isOnTopOf(facts, other.name, name) || isOnTopOf(facts, other.name, name, layers))
          .map((other) => ({ name: other.name, commit: other.commit, base: other.below === null ? null : (recorded(facts, other.below)?.commit ?? null) })),
      }
    }),
    startingBranch: facts.startingBranch,
    startingCommit: facts.startingCommit,
    committerEmail: facts.committerEmail,
    allowWorkflowChanges: facts.allowWorkflowChanges,
  }
}

/**
 * For when nobody knows whether a push arrived. It never answers `pushed`: that a branch is at the right
 * commit does not show who put it there, and the run only owns what it made or moved itself. Someone
 * else can have pushed the same commit, or deleted the branch and made it again.
 *
 * If nothing has moved, the run may try again. Should the first push still arrive after that, the branch
 * is not where Sprout recorded it, and is treated like anyone else's.
 */
export async function settlePush(
  host: PublishingHost,
  client: ProviderClient,
  repo: RepoRef,
  { branches }: Pick<AllowedPush, 'branches'>,
): Promise<Exclude<PushResult, { result: 'pushed' }>> {
  const now = await Promise.all(branches.map(({ name }) => host.branchCommit(client, repo, name)))
  if (branches.every(({ expected }, i) => now[i] === expected)) return { result: 'refused', reason: 'The push has not arrived: no branch has moved. Try again.' }
  return { result: 'unknown' }
}

export interface PullOutcome {
  branch: string
  /** Null if there is none. */
  number: number | null
  result: 'opened' | 'updated' | 'unchanged' | 'skipped' | 'unknown'
  /** Why nothing was done, for the agent. */
  note?: string
}

/**
 * The end of every description. It has the ID that was saved before the draft was asked for, so that one
 * whose number was lost can be told from one that the same person opened by hand.
 */
const footerOf = (attempt: string | null) =>
  `---\n*Made by an agent in Sprout, for the person who opened this pull request.*${attempt === null ? '' : `\n<!-- sprout: ${attempt} -->`}`

/** GitHub may send the lines back with other endings. */
const plain = (text: string) => text.replaceAll('\r\n', '\n').trim()

const textOf = ({ title, description }: PublishRequest['branches'][number], attempt: string | null) => ({
  title: title.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 250) || 'Untitled',
  description: `${description.trim()}\n\n${footerOf(attempt)}`.trim(),
})

/**
 * Opens and updates the drafts for branches that were just pushed, from the bottom up. Doing it again
 * after a failure is safe: it first looks for what is there. `starting` saves an attempt before GitHub is
 * asked for a draft, and `opened` its number at once.
 */
export async function updatePulls(
  host: PublishingHost,
  actor: ActorClient,
  repo: RepoRef,
  /** Read before each write, because the run can be stopped or marked as private in between. */
  readFacts: () => Promise<RunFacts>,
  request: PublishRequest,
  created: ReadonlySet<string>,
  starting: (branch: string, attempt: string) => Promise<void>,
  opened: (branch: string, number: number) => Promise<void>,
): Promise<PullOutcome[]> {
  const outcomes: PullOutcome[] = []
  const layers = layersOf(await readFacts(), request)
  for (const branch of request.branches) {
    const say = (result: PullOutcome['result'], number: number | null, note?: string) => outcomes.push({ branch: branch.name, number, result, note })
    const checkNow = async (fresh = created.has(branch.name)) => {
      const facts = await readFacts()
      checkRequest(facts, request)
      await checkRepository(host, actor, repo, facts, fresh || isContinued(facts, branch.name))
      return facts
    }
    try {
      const facts = await checkNow()
      const known = recorded(facts, branch.name)
      // Its commits are there already, and people may have changed its text or target since.
      if (known?.takenOver) {
        say('unchanged', known.pullNumber, 'Its title and description were left as they are.')
        continue
      }
      const saved = known?.pullAttempt ?? null
      const target = layers.get(branch.name) ?? facts.startingBranch

      const found = await findOwn(host, actor, repo, branch.name, known?.pullNumber ?? null, saved)
      if (found && 'note' in found) {
        say('skipped', found.number, found.note)
        continue
      }
      if (!found) {
        // The same one each time, because an earlier request can still arrive.
        const attempt = saved ?? randomUUID()
        if (saved === null) await starting(branch.name, attempt)
        // Again, because looking took time. The same before an edit.
        await checkNow()
        const number = await open(host, actor, repo, attempt, { ...textOf(branch, attempt), target, source: branch.name })
        if (number === null) say('unknown', null, 'GitHub did not say whether it opened the pull request. Publish again to find out.')
        else {
          await opened(branch.name, number)
          say('opened', number)
        }
        continue
      }
      const { pull } = found
      const wanted = { ...textOf(branch, saved), target }
      if (known?.pullNumber !== pull.number) await opened(branch.name, pull.number)
      // A replay may find a draft this push already opened. Actual edits still require checkNow(false).
      const frozen = await scanFrozen(host, actor, repo, created.has(branch.name), branch.name)
      if (frozen) {
        say('skipped', pull.number, whyFrozen(frozen))
        continue
      }
      const changes = {
        ...(pull.title !== wanted.title && { title: wanted.title }),
        ...(plain(pull.description) !== plain(wanted.description) && { description: wanted.description }),
        ...(pull.target !== wanted.target && { target: wanted.target }),
      }
      if (Object.keys(changes).length > 0) {
        await checkNow(false)
        await host.edit(actor, repo, pull.number, changes)
      }
      say(Object.keys(changes).length > 0 ? 'updated' : 'unchanged', pull.number)
    } catch (error) {
      if (!(error instanceof PublishRefusal) && !(error instanceof ProviderError)) throw error
      say(error instanceof ProviderError && error.outcomeUnknown ? 'unknown' : 'skipped', null, error.message)
      // The ones above would go into a branch without a pull request.
      break
    }
  }
  return outcomes
}

/** The run's own pull request for a branch, or why there must not be one, or null if one can be opened. */
async function findOwn(
  host: PublishingHost,
  actor: ActorClient,
  repo: RepoRef,
  branch: string,
  /** As saved. */
  known: number | null,
  attempt: string | null,
): Promise<{ pull: AgentPull } | { number: number; note: string } | null> {
  const all = (await host.pullsFrom(actor, repo, branch)).filter(({ sourceRepositoryId }) => sourceRepositoryId === repo.hostId)
  // Without a number: one whose answer was lost, or one that someone opened by hand, maybe the starter.
  const isOurs = ({ description }: AgentPull) => attempt !== null && plain(description).endsWith(footerOf(attempt))
  const pull = known !== null ? all.find(({ number }) => number === known) : (all.find((one) => isOurs(one) && one.authorId === actor.account.id) ?? all.find(({ state }) => state === 'open') ?? all[0])
  if (!pull) return known === null ? null : { number: known, note: `Pull request #${known} could not be found, so nothing was changed.` }
  if (pull.state !== 'open') {
    return { number: pull.number, note: `Pull request #${pull.number} was ${pull.state}. It is not opened again, and neither is another one for this branch.` }
  }
  if (pull.authorId !== actor.account.id) return { number: pull.number, note: `Someone else opened pull request #${pull.number} for this branch, so it was left alone.` }
  if (known === null && !isOurs(pull)) return { number: pull.number, note: `Pull request #${pull.number} for this branch was not opened by this run, so it was left alone.` }
  return { pull }
}

/** Null if nobody knows whether it was opened. */
async function open(
  host: PublishingHost,
  actor: ActorClient,
  repo: RepoRef,
  attempt: string,
  input: Parameters<PublishingHost['openDraft']>[2],
): Promise<number | null> {
  try {
    return await host.openDraft(actor, repo, input)
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    if (error.outcomeUnknown) {
      const found = await findOwn(host, actor, repo, input.source, null, attempt)
      return found && 'pull' in found ? found.pull.number : null
    }
    if (error.status === 422) {
      // Never tried again as an ordinary one: that would be ready to merge.
      throw new PublishRefusal(`GitHub did not open a draft pull request from ${input.source} into ${input.target}. The commits were pushed. ${error.message}`)
    }
    if (error.status === 403 && !error.retryAt) {
      throw new PublishRefusal(`GitHub did not let Sprout open a pull request from ${input.source} (403). The commits were pushed. The GitHub App needs "Pull requests: read and write" there, and the account has to be allowed to open pull requests.`)
    }
    throw error
  }
}

export interface PublishSteps {
  host: PublishingHost
  actor: ActorClient
  repo: RepoRef
  facts(): Promise<RunFacts>
  /** Gives a token to push with, for as long as `use` takes. It may reach other repositories. See `push-token.ts`. */
  withToken<T>(workflows: boolean, use: (token: string) => Promise<T>): Promise<T>
  /** The runner's `publish`. */
  push(allowed: AllowedPush): Promise<PushResult>
  /**
   * Before the push, so that a restart in the middle can tell that there was one, and what for. Throws a
   * `PublishRefusal` if the run may not begin one any more.
   */
  started(allowed: Omit<AllowedPush, 'token'>, layers: Map<string, string | null>): Promise<void>
  /** Saves the new commits as the run's own, so that `facts` has them from here on. */
  pushed(branches: Extract<PushResult, { result: 'pushed' }>['branches'], layers: Map<string, string | null>): Promise<void>
  /**
   * `endsPush`: the push that `started` announced is over, and moved nothing. Otherwise this request never
   * got that far, which says nothing about an earlier push that is still unclear.
   */
  refused(reason: string, changed: string[], endsPush: boolean): Promise<void>
  /** Nobody can say whether it arrived. From here on `facts` has `hasUnclearPush`, until a person has settled it. */
  unclear(): Promise<void>
  /** Before a draft is asked for. Has to be saved for good when this returns, so that `facts` has it as `pullAttempt`. */
  pullStarting(branch: string, attempt: string): Promise<void>
  pullOpened(branch: string, number: number): Promise<void>
  /** Only for tests. See `provider-trial.ts`. */
  proven?: readonly string[]
}

export interface PublishOutcome {
  /** For the runner's `answer`. */
  answer: { ok: boolean; message: string; freshBranchesOnly?: true }
  pulls: PullOutcome[]
  /** For the person who started the run. */
  warnings: string[]
}

/**
 * Handles one request from beginning to end. The caller makes sure that a run handles one at a time,
 * and opens no repository in the meantime.
 */
export async function publish(
  steps: PublishSteps,
  request: PublishRequest,
  /**
   * How this very request ended before, if its push is over and saved, but maybe not all that follows.
   * Nothing is pushed then.
   */
  earlier: PushResult | null = null,
): Promise<PublishOutcome> {
  const { host, actor, repo } = steps
  let result: PushResult
  let layers: Map<string, string | null>
  if (earlier?.result === 'refused') return { answer: { ok: false, message: earlier.reason }, pulls: [], warnings: [] }
  if (earlier?.result === 'unknown') return { answer: { ok: false, message: unclearMessage }, pulls: [], warnings: [unclearMessage] }
  // Before anything is written there, also when an earlier push is only being finished: the host can have
  // been taken off the list since. What was pushed stays pushed, and that is what the agent is told.
  const mayWrite = isProven(actor.baseUrl, steps.proven)
  if (earlier) return mayWrite ? afterPush(steps, request, earlier.branches) : { answer: pushedOnly(notProven), pulls: [], warnings: [] }
  try {
    if (!mayWrite) throw new PublishRefusal(notProven)
    const before = await steps.facts()
    // Without this a request that makes no sense would cost a token.
    checkRequest(before, request)
    // Nor for a repository where nothing may be published. All of it is looked at again right before the push.
    await checkRepository(host, actor, repo, before, forksAllowedForAll(before, request))
    const wanted = layersOf(before, request)
    layers = wanted
    result = await steps.withToken(before.allowWorkflowChanges, async (token) => {
      const facts = await steps.facts()
      const allowed = await decidePush(host, actor, repo, facts, request)
      // The token was made for what the setting said a moment ago.
      if (facts.allowWorkflowChanges && !before.allowWorkflowChanges) allowed.allowWorkflowChanges = false
      await steps.started(allowed, wanted)
      const pushed = await steps.push({ ...allowed, token })
      return pushed.result === 'unknown' ? settlePush(host, actor, repo, allowed).catch(() => pushed) : pushed
    })
  } catch (error) {
    if (!(error instanceof PublishRefusal) && !(error instanceof ProviderError)) throw error
    await steps.refused(error.message, error instanceof PublishRefusal ? error.changed : [], false)
    return { answer: { ok: false, message: error.message }, pulls: [], warnings: [] }
  }
  if (result.result === 'refused') {
    await steps.refused(result.reason, [], true)
    return { answer: { ok: false, message: result.reason }, pulls: [], warnings: [] }
  }
  if (result.result === 'unknown') {
    await steps.unclear()
    return { answer: { ok: false, message: unclearMessage }, pulls: [], warnings: [unclearMessage] }
  }

  await steps.pushed(result.branches, layers)
  return afterPush(steps, request, result.branches)
}

/** The pull requests, once the commits are there and saved as the run's own. Doing it again does no harm. */
async function afterPush(
  steps: PublishSteps,
  request: PublishRequest,
  branches: Extract<PushResult, { result: 'pushed' }>['branches'],
): Promise<PublishOutcome> {
  const { host, actor, repo } = steps
  const created = new Set(branches.filter(({ before }) => before === null).map(({ name }) => name))
  const facts = await steps.facts()
  const pulls = await updatePulls(host, actor, repo, steps.facts, request, created, steps.pullStarting, steps.pullOpened)
  const warnings: string[] = []
  let freshBranchesOnly = false
  for (const { name, before, after } of branches) {
    if (before === after) continue
    let frozen: AgentPull | null
    try {
      const repository = await host.repository(actor, repo)
      const continued = isContinued(facts, name)
      if (repository.forkCount !== 0 && !continued) freshBranchesOnly = true
      refuseThere(repository, before === null || continued)
      frozen = await scanLocalPulls(host, actor, repo, name)
    } catch {
      // The push is done, so this can only be told. Saying nothing would look like all is well.
      warnings.push(`Sprout could not check whether a pull request with ${name} was taken out of draft, or set to merge, during the push. Look at it before you merge: the last push may have got in.`)
      continue
    }
    if (frozen) warnings.push(`Pull request #${frozen.number} was taken out of draft, or set to merge, while the agent was pushing to ${name}. The last push may have got in.`)
  }
  const lines = pulls.map(({ branch, number, result: how, note }) => {
    const done = { opened: 'a draft was opened', updated: 'its text or target was updated', unchanged: 'is up to date', skipped: 'nothing was changed', unknown: 'not known' }[how]
    const address = number === null ? '' : ` ${host.pullUrl(actor, repo.name, number)}`
    return `${branch}: ${number === null ? 'no pull request' : `pull request #${number}`}, ${done}.${note ? ` ${note}` : ''}${address}`
  })
  // The agent is told in the lines. The starter would otherwise see a push and no word about what is missing.
  const missing = pulls.flatMap(({ branch, number, note }) => (number === null && note ? [`${branch} was pushed, but got no pull request then. ${note}`] : []))
  const guidance = freshBranchesOnly ? ['For later commits, publish only fresh branches. Leave previously published branches out of the request.'] : []
  const message = ['Pushed.', ...guidance, ...lines, ...warnings].join('\n').slice(0, 10_000)
  return { answer: { ok: true, message, ...(freshBranchesOnly && { freshBranchesOnly: true }) }, pulls, warnings: [...missing, ...warnings] }
}
