/**
 * Sending an agent back to a pull request that an earlier run opened. See docs/agents-design.md, section 7.
 *
 * It is a run like any other, except that it takes over the branches of the one before. It may add
 * commits to that one pull request's branch, and do nothing else: it cannot rewrite the branch, open another
 * pull request, or change the text of this one.
 *
 * A pull request into a fork can come from the same branch, and then gets the commits too. GitHub does not
 * list those reliably, so the dialog says it, and nothing here can check for them.
 *
 * Agents never push to a pull request that is ready for review. So if it is, the person who starts this
 * turns it back into a draft with the same press of a button, and has been told so before.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { personOf, seesRun } from '../access.ts'
import type { Auth } from '../auth.ts'
import { actAs } from '../connections/actor.ts'
import { findProvider } from '../connections/registry.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { agentRunBranches, agentRunRepositories, agentRuns, agentSettings, issues } from '../db/schema.ts'
import { act, actionsEnabled } from '../pulls/acting.ts'
import { type FoundPull, findPull } from '../pulls/reading.ts'
import { isUniqueViolation } from '../routes/auth.ts'
import { ProviderError } from '../connections/client.ts'
import type { Run } from './claim.ts'
import { feedbackParts, introduction, pullPart, quote } from './feedback.ts'
import { BEFORE_NOTE, HOW_TO_USE_THE_ISSUE, howToWork, issueText } from './prompt.ts'
import { type AgentName, agentName } from './programs.ts'
import { unknownIfRefused } from './protection.ts'
import { publishProblem } from './publish-preview.ts'
import { PublishRefusal, findFrozen, refuseGuarded } from './publishing.ts'
import { hasUnclearPush } from './run-publishing.ts'
import { runner, runnerInstalled } from './runner.ts'
import { ACTIVE, type Choice, type RunAccounts, USUAL_RUN_MS, accountsShown, findByRequest, isActive, prepareIn, refuse, requireRunner, saveRun, showRun } from './runs.ts'

/** Leaves room for what was said about the pull request, which matters more by now. */
const MAX_ISSUE_COMMENTS = 30_000
/** The runner fetches 50 branches at most, and one of them is the target. */
const MAX_BRANCHES = 49

/** The runs that have the pull request's branch, newest first. None if no agent made it, or for an issue the person does not see. */
const runsOn = (auth: Auth, { pull, repository }: Pick<FoundPull, 'pull' | 'repository'>) =>
  db
    .select({ run: agentRuns, opened: agentRunRepositories })
    .from(agentRunBranches)
    .innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
    .innerJoin(agentRuns, eq(agentRuns.id, agentRunRepositories.runId))
    .where(
      and(
        eq(agentRuns.workspaceId, repository.workspaceId),
        eq(agentRunRepositories.integrationId, repository.integrationId),
        eq(agentRunRepositories.hostId, repository.hostId),
        eq(agentRunBranches.pullRequestNumber, pull.number),
        eq(agentRunBranches.name, pull.sourceBranch),
        seesRun(personOf(auth), agentRuns.issueKey),
      ),
    )
    .orderBy(desc(agentRuns.createdAt), desc(agentRuns.id))

/** For the pull request's page: whether an agent can go on with it, and the run that did last. Asks nobody. */
export async function showForPull(auth: Auth, pullRequestId: string) {
  const found = await findPull(auth, pullRequestId)
  const [settings] = await db.select({ enabled: agentSettings.enabled }).from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id))
  const runs = runnerInstalled() && settings?.enabled ? await runsOn(auth, found) : []
  // One that went on with another pull request of the same stack only knows of this one.
  const last = runs.find(({ run }) => run.followsPullNumber === null || run.followsPullNumber === found.pull.number)
  return { run: last ? await showRun(auth, last.run.id) : null }
}

interface Wanted {
  pullRequestId: string
  note: string
  /** The parts of what was said that the person does not want sent. */
  leftOut: string[]
  /** Without one, it is that of the last run if the person is signed in to it. */
  agent?: AgentName
}

/** Another run has the branches. Only one can at a time. */
const taken = () => refuse('already_running', 'An agent is still working on these branches. Wait until it is done, or stop it first.')

async function prepare(auth: Auth, { pullRequestId, note, leftOut, agent }: Wanted, shown?: RunAccounts) {
  requireRunner(auth)
  const found = await findPull(auth, pullRequestId)
  const [last] = await runsOn(auth, found)
  if (!last) throw refuse('not_ours', 'Only pull requests that an agent opened from Sprout can be gone on with.')
  const { run: before, opened } = last
  const [active] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.workspaceId, auth.workspace.id), eq(agentRuns.branchPrefix, before.branchPrefix), inArray(agentRuns.state, [...ACTIVE])))
  if (active || isActive(before)) throw taken()
  if (await hasUnclearPush(before.id)) {
    throw refuse('unclear_push', 'It is not known whether a push of the last run arrived. Open that run and look at its branches first.')
  }

  const prepared = await prepareIn(auth, found.repository.id, { wanted: agent, usual: agentName.safeParse(before.agent).data }, shown)
  const { repository, integration, acting, host, seen } = prepared
  const code = findProvider(integration.provider).code!
  const problem = await publishProblem(auth, integration, repository)
  if (problem) throw refuse('cannot_publish', problem)
  const [settings] = await db.select().from(agentSettings).where(eq(agentSettings.workspaceId, auth.workspace.id))
  if (before.openedPrivateAt && !settings?.allowPrivateToPublic) {
    throw refuse('cannot_publish', `${seen.name} is public, and the run before had opened a private repository. This workspace does not allow publishing from one to the other.`)
  }

  const read = await actAs(
    auth,
    integration,
    repository.id,
    async (actor) => {
      const pull = await code.pullRequest(actor, repository, found.pull.number)
      if (pull.state !== 'draft' && pull.state !== 'open') return { pull }
      const publishing = code.publishing!
      const [conversation, checks, sameBranch, frozen] = await Promise.all([
        code.conversation(actor, repository, pull.number),
        host.failedChecks(actor, repository, pull.headSha),
        publishing.pullsFrom(actor, repository, pull.sourceBranch),
        // The one itself can be made a draft again with this start. Others are for whoever made them ready.
        findFrozen(publishing, actor, repository, pull.sourceBranch, pull.number),
        refuseGuarded(publishing, actor, repository, pull.sourceBranch),
      ])
      return { pull, conversation, checks, own: sameBranch.find(({ number }) => number === pull.number), frozen }
    },
    acting.connectionId,
  ).catch((error: unknown) => {
    if (error instanceof PublishRefusal) throw refuse('cannot_publish', error.message)
    if (error instanceof ProviderError && error.status === 404) throw refuse('gone', `Pull request #${found.pull.number} is no longer there.`)
    return asApiError(error)
  })
  const { pull } = read
  if (!read.conversation || read.own?.state !== 'open') {
    throw refuse('not_open', `Pull request #${pull.number} is ${pull.state === 'merged' || pull.state === 'closed' ? pull.state : 'not open'}, so nothing can be added to it.`)
  }
  if (pull.sourceBranch !== found.pull.sourceBranch) throw refuse('not_ours', `Pull request #${pull.number} now comes from another branch than the one the agent made.`)
  const { own, frozen, conversation, checks } = read
  if (own.sourceRepositoryId !== repository.hostId) throw refuse('not_ours', `Pull request #${pull.number} does not come from a branch in ${seen.name}.`)
  if (own.isQueued) throw refuse('frozen', `Pull request #${pull.number} is in a merge queue. Take it out first.`)
  if (own.autoMerge) throw refuse('frozen', `Pull request #${pull.number} is set to merge by itself. Turn that off first.`)
  if (frozen) {
    throw refuse('frozen', `Pull request #${frozen.number} contains this branch too, and is ready for review or set to merge. Agents change only drafts, so make that one a draft first.`)
  }
  if (!own.isDraft && !actionsEnabled(integration)) {
    throw refuse('frozen', `Pull request #${pull.number} is ready for review, and agents change only drafts. An administrator has turned off changing pull requests from Sprout, so make it a draft at ${integration.name} first.`)
  }

  const branches = await db
    .select()
    .from(agentRunBranches)
    .where(eq(agentRunBranches.runRepositoryId, opened.id))
    .orderBy(asc(agentRunBranches.createdAt), asc(agentRunBranches.id))
  if (branches.length > MAX_BRANCHES) throw refuse('too_many', 'These are more branches than a run can take over.')
  // People can have changed where it goes, such as after the one below it was merged.
  const below = branches.find(({ name }) => name === pull.targetBranch) ?? null
  const baseBranch = below ? opened.baseBranch : pull.targetBranch

  const [issue] = before.issueId ? await db.select().from(issues).where(eq(issues.id, before.issueId)) : []
  const about = issue && (await issueText(db, issue, MAX_ISSUE_COMMENTS))
  const { parts: said, note: missing } = feedbackParts(conversation, checks)
  const always = (text: string) => ({ id: null, label: null, author: null, isOutsider: false, text })
  const parts = [
    always([introduction(seen.name, pull, baseBranch, [...howToWork(prepared.agent), ...(issue ? HOW_TO_USE_THE_ISSUE : [])]), ...(about ? [`The pull request is for this issue:\n\n${quote(about.text, 90_000)}`] : []), pullPart(pull)].join('\n\n')),
    ...said,
    ...(missing ? [always(`(${missing})`)] : []),
  ]
  const unwanted = new Set(leftOut)
  const chosen = parts.filter(({ id }) => id === null || !unwanted.has(id))
  const text = chosen.map((part) => part.text).join('\n\n')
  return {
    ...{ ...prepared, found, before, opened, pull, branches, below, baseBranch, parts },
    isDraft: own.isDraft,
    issue: issue && about ? { key: issue.key, authors: about.authors } : null,
    hasSomethingToDo: note !== '' || chosen.some(({ id }) => id !== null),
    input: note ? text + BEFORE_NOTE + note : text,
  }
}

/** What an agent would be sent back with, in parts that the person can leave out, and everything else they agree to. */
export async function previewFollowUp(auth: Auth, pullRequestId: string, wanted?: AgentName) {
  const { parts, seen, pull, isDraft, issue, baseBranch, host, repository, integration, before, agent, account, acting } = await prepare(auth, { pullRequestId, note: '', leftOut: [], agent: wanted })
  // While the person reads, as for a first run.
  void runner.prepare().catch(() => {})
  const protection = await actAs(auth, integration, repository.id, (actor) => host.protection(actor, repository, baseBranch)).catch(unknownIfRefused)
  return {
    /** Joined by an empty line they are the text, with `beforeNote` and the note at the end if there is one. */
    parts,
    beforeNote: BEFORE_NOTE,
    repository: seen.name,
    number: pull.number,
    branch: pull.sourceBranch,
    /** The branch the pull request, or the stack it is in, goes into. */
    baseBranch,
    /** It is ready for review, and starting makes it a draft again. */
    returnsToDraft: !isDraft,
    /** The issue it is for is still there, so the agent can comment on it. */
    hasIssue: issue !== null,
    /** That issue, and who wrote what is sent of it. It is in the first part, so it cannot be left out. */
    issue,
    host: integration.name,
    ...(await accountsShown(auth, agent, account, acting)),
    /** That of the last run, unless another program goes on. */
    model: agent === before.agent ? before.model : null,
    protection,
    usualMinutes: USUAL_RUN_MS / 60_000,
  }
}

/**
 * Starts one. `input` is the text the person saw, and `returnsToDraft` whether they were told that the pull
 * request becomes a draft again.
 */
export async function startFollowUp(
  auth: Auth,
  { input, requestId, accounts, returnsToDraft, model, ...wanted }: Wanted & Choice & { input: string; requestId: string; accounts: RunAccounts; returnsToDraft: boolean },
): Promise<Run> {
  requireRunner(auth)
  const earlier = await findByRequest(auth, requestId)
  if (earlier) return earlier
  const ready = await prepare(auth, wanted, accounts)
  const { found, before, opened, pull, branches, below, baseBranch, acting } = ready
  if (ready.input !== input) {
    throw refuse('input_changed', 'Something was said or changed on the pull request since you opened this. Look at what will be sent again, then start it.')
  }
  if (!ready.hasSomethingToDo) throw refuse('nothing_to_do', 'There is nothing for the agent to do. Pick a comment or a check, or write a note.')
  if (!ready.isDraft && !returnsToDraft) {
    throw refuse('pull_changed', `Pull request #${pull.number} was marked ready for review since you opened this. Look at it again, then start it.`)
  }

  try {
    return await saveRun(
      auth,
      ready,
      {
        ...{ issueId: before.issueId, issueKey: before.issueKey, input, branchPrefix: before.branchPrefix, requestId, agent: wanted.agent, model },
        offeredPrivate: before.offeredPrivate || ready.seen.visibility !== 'public',
        ...{ followsId: before.id, followsPullNumber: pull.number, openedPrivateAt: before.openedPrivateAt },
      },
      { baseBranch, baseSha: opened.baseSha },
      async (tx, runRepositoryId) => {
        // Where they are is read when they are fetched, so that nothing people add until then is missed.
        const copies = await tx
          .insert(agentRunBranches)
          .values(
            branches.map(({ name, changedByOthers, pullRequestId, pullRequestNumber, pullAttempt, createdAt }) => ({
              ...{ runRepositoryId, name, changedByOthers, pullRequestId, pullRequestNumber, pullAttempt, createdAt, takenOver: true },
            })),
          )
          .returning({ id: agentRunBranches.id, name: agentRunBranches.name })
        const idOf = new Map(copies.map(({ id, name }) => [name, id]))
        for (const branch of branches) {
          const parent = branch.name === pull.sourceBranch ? below : branches.find(({ id }) => id === branch.parentId)
          if (parent) await tx.update(agentRunBranches).set({ parentId: idOf.get(parent.name) }).where(eq(agentRunBranches.id, idOf.get(branch.name)!))
        }
      },
      ready.isDraft ? undefined : async () => {
        // The uncommitted insert owns the prefix, but no worker can see it. A refusal rolls it back.
        const done = await act(auth, found, { requestId: randomUUID(), connectionId: acting.connectionId, headSha: pull.headSha, action: { kind: 'draft' } })
        if (done.result !== 'done') throw refuse('not_a_draft', done.message ?? `Pull request #${pull.number} could not be made a draft, so nothing was started.`)
      },
    )
  } catch (error) {
    // Someone else has sent an agent there in the meantime.
    if (isUniqueViolation(error)) throw taken()
    throw error
  }
}
