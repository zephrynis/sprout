/**
 * Starting runs of agents from a connected app, such as an AI assistant, for the person who connected it. See
 * docs/agents-design.md, section 12, and docs/mcp.md.
 *
 * The assistant is not the person. It reads issues and pull requests that anyone may have written, and those can
 * talk it into things. So what it says never starts anything. It can only prepare a preview. Sprout then has the app
 * put its own question to the person, and only the answer to that question starts what the question said.
 *
 * What is started, by whom and within which limits is decided by the same functions as for the web app.
 */
import { createHash } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import { z } from 'zod'
import { personOf } from '../access.ts'
import { type Auth, asRunStarter } from '../auth.ts'
import type { Protection } from '../connections/code-host.ts'
import { db } from '../db/client.ts'
import { type WantedRun, agentRunPreviews, issues } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { isIssue } from '../issue-changes.ts'
import { findPull } from '../pulls/reading.ts'
import type { Run } from './claim.ts'
import { name, quote, visible } from './feedback.ts'
import { previewFollowUp, startFollowUp } from './follow-ups.ts'
import { type AgentName, titleOf } from './programs.ts'
import { previewReview, showForPull as reviewsOf, startReview } from './reviews.ts'
import { findByRequest, isActive, previewRun, refuse, showForIssue, showRun, startRun } from './runs.ts'

/** Long enough to read it and answer. */
const PREVIEW_MINUTES = 30
/** The person has to read it in whatever window their app has for questions. */
export const MAX_NOTE = 4_000
/** Of what the agent is sent, for the assistant. All of it would crowd out everything else it has to keep in mind. */
const MAX_SENT = 20_000

/** Something that could be started, as it stands now. */
interface Offer {
  /** Everything the person agrees to. If any of it changes, they have to look again. */
  shown: object
  /** The same in words, for the question they are asked. */
  question: string
  /** The text for the agent. Null for a review, which is written from the changes when it begins. */
  input: string | null
  /** What `shown` leaves out, because it says nothing to a person. */
  accounts: object
  /** Where they could start it in Sprout instead. */
  page: string
  start: (requestId: string) => Promise<Run>
}

const PROTECTED: Record<Protection, string | null> = {
  protected: null,
  missing: 'is not protected: the repository’s own checks start before anyone has read the code, and could merge it if they can write there',
  unknown: 'may not be protected: Sprout can’t tell. If it is not, the repository’s own checks could merge the code before anyone has read it',
}

const list = (items: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(items)

/** Which program does it, with which accounts and for how long, said the same way for all three. */
const usage = ({ agent, model, account, agentKind, usualMinutes }: { agent: AgentName; model?: string | null; account: string; agentKind: string | null; usualMinutes: number }) =>
  [
    `Agent: ${titleOf(agent)}${model ? `, with the model ${name(model)}` : ''}.`,
    `Accounts: ${name(account)} at the code host, and your ${titleOf(agent)} account${agentKind ? ` (${name(agentKind)})` : ''}, for up to ${usualMinutes} minutes.`,
  ].join('\n\n')

const instructions = (note: string) => (note ? `Instructions for the agent:\n${quote(note, MAX_NOTE * 2)}` : 'Instructions for the agent: none.')

async function offerWork(auth: Auth, wanted: Extract<WantedRun, { kind: 'work' }>): Promise<Offer> {
  const [issue] = await db.select({ key: issues.key, title: issues.title }).from(issues).where(isIssue(personOf(auth), wanted.issueKey))
  if (!issue) throw notFound('Issue')
  const preview = await previewRun(auth, wanted)
  const { run } = await showForIssue(auth, issue.key)
  const { repositories, leftOut, keepsPrivateApart, agent, account, agentKind, reviewsDrafts, usualMinutes, authors, input, accounts } = preview
  const isWorkedOn = run !== null && isActive(run)
  const publishable = repositories.filter(({ canPublish }) => canPublish)
  const named = ({ name: repository, isPrivate, canWrite, canPublish }: (typeof repositories)[number]) =>
    `${name(repository)} (${[isPrivate ? 'private' : 'public', ...(canWrite ? [] : ['read only']), ...(canPublish ? [] : ['no pushes'])].join(', ')})`
  const warnings = publishable.flatMap(({ name: repository, branch, protection }) => {
    const why = protection && PROTECTED[protection]
    return why ? [`${name(branch)} in ${name(repository)} ${why}.`] : []
  })
  return {
    shown: {
      ...{ issue, instructions: wanted.note, writtenBy: authors, isWorkedOn, agent: titleOf(agent), account, agentAccount: agentKind, usualMinutes },
      repositories: repositories.map(({ id: _, ...repository }) => repository),
      ...{ repositoriesLeftOut: leftOut, privateRepositoryEndsPublishing: keepsPrivateApart, reviewsDraftsAutomatically: reviewsDrafts },
    },
    question: [
      `Start a Sprout agent on ${issue.key}: ${name(issue.title)}`,
      ...(isWorkedOn ? ['An agent is already working on this issue. This starts another one.'] : []),
      usage(preview),
      `Repositories it can use: ${repositories.map(named).join('; ')}.`,
      publishable.length > 0
        ? `Publishing: it can push to its own branches and open draft pull requests in ${list(publishable.map((one) => name(one.name)))} as ${name(account)}, without asking again. Sprout never merges for it.`
        : `Publishing: none. ${repositories.length === 1 ? (repositories[0].publishProblem ?? '') : 'It cannot push to any of them.'}`.trim(),
      ...(keepsPrivateApart && publishable.length > 0 && repositories.some(({ isPrivate }) => isPrivate) ? ['Once it has opened a private repository, it can publish to public ones no more.'] : []),
      ...warnings,
      reviewsDrafts
        ? `Automatic review: when it has finished, another agent reviews each draft. That uses the same accounts, for up to ${usualMinutes} minutes each.`
        : 'Automatic review: off.',
      `The issue moves to In progress. The agent is sent its text and comments, written by ${list(authors.map(name))}, and may comment on it and change its status.`,
      instructions(wanted.note),
    ].join('\n\n'),
    ...{ input, accounts, page: `/issues/${issue.key}` },
    start: (requestId) => startRun(auth, { issueKey: wanted.issueKey, note: wanted.note, input, requestId, accounts, reviewsDrafts, agent, model: null }),
  }
}

async function offerReview(auth: Auth, { pullRequestId }: Extract<WantedRun, { kind: 'review' }>): Promise<Offer> {
  const { pull } = await findPull(auth, pullRequestId)
  const preview = await previewReview(auth, pullRequestId)
  const { repository, agent, account, agentKind, usualMinutes, accounts } = preview
  const wasAsked = pull.reviewers.some((one) => one.state === 'pending' && one.name === account)
  const pullRequest = { repository, number: pull.number, title: pull.title, state: pull.state, commit: pull.headSha }
  return {
    shown: { pullRequest, agent: titleOf(agent), account, agentAccount: agentKind, usualMinutes, countsAsYourReview: wasAsked },
    question: [
      `Have a Sprout agent review #${pull.number} in ${name(repository)}: ${name(pull.title)}`,
      usage(preview),
      `Repository: it can read ${name(repository)}, and cannot change or run the code.`,
      `Publishing: one review that only comments, posted as ${name(account)} and marked as written by an agent. It never approves, blocks or merges.`,
      ...(wasAsked ? ['You were asked for a review yourself. The code host may count this one as yours.'] : []),
      `The latest commit is ${pull.headSha.slice(0, 7)}. A later push makes the review out of date.`,
    ].join('\n\n'),
    ...{ input: null, accounts, page: `/pull-requests/${pull.id}` },
    start: (requestId) => startReview(auth, { pullRequestId, requestId, accounts, agent, model: null }),
  }
}

async function offerFollowUp(auth: Auth, { pullRequestId, note, include, leaveOut }: Extract<WantedRun, { kind: 'follow_up' }>): Promise<Offer> {
  const { pull } = await findPull(auth, pullRequestId)
  const preview = await previewFollowUp(auth, pullRequestId)
  const { repository, number, branch, baseBranch, returnsToDraft, issue, agent, model, account, agentKind, protection, usualMinutes, accounts } = preview
  const unknown = [...include, ...leaveOut].find((id) => !preview.parts.some((part) => part.id === id))
  if (unknown !== undefined) throw new ApiError(400, 'invalid_request', `There is no part "${unknown}". Preview it without include and leaveOut to see which there are.`)
  // As in the web app: what people outside the repository wrote is left out unless the person wants it.
  const isSent = (part: (typeof preview.parts)[number]) => part.id === null || (!leaveOut.includes(part.id) && (!part.isOutsider || include.includes(part.id)))
  const leftOut = preview.parts.flatMap((part) => (isSent(part) ? [] : [part.id!]))
  const said = preview.parts.filter(({ id }) => id !== null)
  const sent = said.filter(isSent)
  if (!note && sent.length === 0) throw refuse('nothing_to_do', 'There is nothing for the agent to do. Pass instructions, or include something that was said.')
  const text = preview.parts.filter(isSent).map((part) => part.text).join('\n\n')
  const input = note ? text + preview.beforeNote + note : text
  const named = ({ label, author, isOutsider }: (typeof said)[number]) => `${name(label ?? '')}${author ? ` by ${name(author)}` : ''}${isOutsider ? ' (from outside the repository)' : ''}`
  const danger = PROTECTED[protection]
  return {
    shown: {
      pullRequest: { repository, number, title: pull.title, branch, baseBranch },
      ...{ instructions: note, agent: titleOf(agent), model, account, agentAccount: agentKind, usualMinutes, protection },
      ...{ becomesDraftAgain: returnsToDraft, issue: issue && { key: issue.key, writtenBy: issue.authors }, canCommentOnIssue: issue !== null, reviewsDraftsAutomatically: false },
      parts: said.map(({ id, label, author, isOutsider }, i) => ({ id, label, author, isOutsider, isSent: isSent(said[i]) })),
    },
    question: [
      `Send a Sprout agent back to #${number} in ${name(repository)}: ${name(pull.title)}`,
      usage(preview),
      `Repository: it can work in ${name(repository)}.`,
      `Publishing: it can add commits to ${name(branch)} as ${name(account)}, without asking again, and push to no other branch. Another pull request from that branch, such as one into a fork, gets them too.`,
      ...(returnsToDraft ? [`#${number} is ready for review. Starting turns it back into a draft.`] : []),
      ...(danger ? [`${name(baseBranch)} ${danger}.`] : []),
      'Automatic review: none after a follow-up.',
      sent.length > 0 ? `It is sent the pull request’s title and description, and ${sent.length} of ${said.length} comments and checks:\n${sent.map((part) => `- ${named(part)}`).join('\n')}` : 'It is sent the pull request’s title and description, and none of its comments or checks.',
      ...(issue ? [`It is also sent the issue ${issue.key} with its comments, written by ${list(issue.authors.map(name))}, and may comment on it and change its status.`] : []),
      instructions(note),
    ].join('\n\n'),
    ...{ input, accounts, page: `/pull-requests/${pull.id}` },
    start: (requestId) => startFollowUp(auth, { pullRequestId, note, leftOut, input, requestId, accounts, returnsToDraft, agent, model }),
  }
}

function offerOf(auth: Auth, wanted: WantedRun): Promise<Offer> {
  if (wanted.kind === 'work') return offerWork(auth, wanted)
  return wanted.kind === 'review' ? offerReview(auth, wanted) : offerFollowUp(auth, wanted)
}

/** Built the same way each time, so the order of what is in it is the same too. */
const fingerprintOf = ({ shown, question, input, accounts }: Offer) =>
  createHash('sha256').update(JSON.stringify([shown, question, input, accounts])).digest('hex')

/** What would be started, for the assistant to show its user. Starts nothing. */
export async function previewForApp(given: Auth, wanted: WantedRun) {
  const auth = asRunStarter(given)
  // Before anything else, so that what the person reads in the question is exactly what the agent gets.
  if ('note' in wanted) wanted = { ...wanted, note: visible(wanted.note).trim() }
  const offer = await offerOf(auth, wanted)
  await db.delete(agentRunPreviews).where(lt(agentRunPreviews.expiresAt, new Date()))
  const [preview] = await db
    .insert(agentRunPreviews)
    .values({ grantId: auth.app!.grantId, wanted, fingerprint: fingerprintOf(offer), expiresAt: new Date(Date.now() + PREVIEW_MINUTES * 60_000) })
    .returning()
  return {
    previewId: preview.id,
    expiresAt: preview.expiresAt,
    summary: offer.question,
    details: offer.shown,
    /** Written by others for the most part. */
    sentToAgent: offer.input === null ? null : { characters: offer.input.length, text: offer.input.slice(0, MAX_SENT), isCut: offer.input.length > MAX_SENT },
    page: offer.page,
  }
}

export type Step = { run: Run } | { question: string; confirmation: string; page: string }

const mine = (auth: Auth, previewId: string) => and(eq(agentRunPreviews.id, previewId), eq(agentRunPreviews.grantId, auth.app!.grantId))

/**
 * Starts what a preview showed, or says what to ask the person first. `confirmation` is what came back with their yes:
 * only that of this preview counts. Everything is looked at anew both before they are asked and after they have
 * answered. Calling it again once the run is there answers with that run.
 */
export async function startForApp(given: Auth, previewId: string, confirmation: string | null): Promise<Step> {
  const auth = asRunStarter(given)
  if (!z.uuid().safeParse(previewId).success) throw notFound('Preview')
  // Read first: once it is gone because of a start, the run is there to be found.
  const [preview] = await db.select().from(agentRunPreviews).where(mine(auth, previewId))
  const started = async () => {
    const run = await findByRequest(auth, previewId)
    return run?.workspaceId === auth.workspace.id ? run : null
  }
  const earlier = await started()
  if (earlier) return { run: earlier }
  if (!preview || preview.expiresAt < new Date()) throw refuse('preview_expired', 'There is no such preview, or it has expired. Nothing was started. Make a new one.')

  try {
    const offer = await offerOf(auth, preview.wanted)
    if (fingerprintOf(offer) !== preview.fingerprint) {
      throw refuse('preview_changed', 'What this would start has changed since the preview. Nothing was started. Make a new preview, and show it to the user.')
    }
    if (confirmation !== preview.confirmation) return { question: offer.question, confirmation: preview.confirmation, page: offer.page }
    const run = await offer.start(preview.id)
    await db.delete(agentRunPreviews).where(mine(auth, previewId))
    return { run }
  } catch (error) {
    // The same request, sent twice, can be what is in the way of this one.
    const run = error instanceof ApiError ? await started() : null
    if (run) return { run }
    throw error
  }
}

/** The person said no, so a yes to the same question no longer counts. */
export async function dropPreview(given: Auth, previewId: string) {
  const auth = asRunStarter(given)
  if (z.uuid().safeParse(previewId).success) await db.delete(agentRunPreviews).where(mine(auth, previewId))
}

/** How a run is going and what came of it. What anyone but a guest can see in Sprout who sees its issue, so nothing of its log. */
export async function showForApp(given: Auth, runId: string) {
  const auth = asRunStarter(given)
  const run = await showRun(auth, runId)
  const pullRequests = run.repositories.flatMap(({ name: repository, pullRequests: pulls }) => pulls.map((pull) => ({ repository, ...pull })))
  return {
    runId: run.id,
    page: `/runs/${run.id}`,
    ...{ kind: run.kind, about: run.issueKey, state: run.state, stage: run.stage, isStopping: run.isStopping, follows: run.follows },
    ...{ startedBy: run.starter?.name ?? null, endReason: run.endReason, needs: run.needs, warnings: run.warnings, hasUnclearPush: run.hasUnclearPush },
    ...{ usualMinutes: run.usualMinutes, createdAt: run.createdAt, startedAt: run.startedAt, endedAt: run.endedAt },
    review: run.review && { ...run.review, page: run.review.pullRequest && `/pull-requests/${run.review.pullRequest.id}` },
    pullRequests: await Promise.all(
      pullRequests.map(async (pull) => {
        const { run: review } = await reviewsOf(auth, pull.id)
        return {
          ...pull,
          page: `/pull-requests/${pull.id}`,
          latestAgentReview: review && { runId: review.id, state: review.state, verdict: review.review?.verdict ?? null, isOutdated: review.review?.isOutdated ?? null },
        }
      }),
    ),
  }
}
