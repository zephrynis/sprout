import type { AgentNotification, IssueNotification, PullRequestEvent, PullRequestNotification } from '@/lib/api/client'
import { plainText } from '@/lib/plain-text'
import type { SyncedNotification } from '@/lib/sync'
import type { Issue, IssueStatus, PullRequestState } from '@/lib/types'
import { AGENT_VERDICT, reasonText } from '@/components/agents/runs'

/** News about an issue, with how the comment starts if it is about one. */
export type IssueNews = Extract<SyncedNotification, IssueNotification>

export const NOTIFICATION_TYPES: { value: SyncedNotification['type']; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'mention', label: 'Mentions' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
  { value: 'pull_request', label: 'Pull requests' },
  { value: 'agent', label: 'Agents' },
  { value: 'release', label: 'Sprout releases' },
]

/** One row in the list: a notification, shaped for display. */
export interface InboxItem {
  id: string
  type: SyncedNotification['type']
  actor: string
  /** What happened, phrased to follow the actor's name ("commented", "moved to Done"). */
  verb: string
  /** Issue key, a pull request's number, or the version of a release. */
  ref: string
  title: string
  time: string
  unread: boolean
  status?: IssueStatus
  /** Set for pull requests. */
  pull?: { id: string; state: PullRequestState }
  /** Set for agents: the run it is about. */
  runId?: string
  /** Set for releases of Sprout: the page that says what changed. */
  releaseUrl?: string
  /** Text written by the actor, when there is some (comments): the row's preview line. */
  excerpt?: string
}

/** What happened, after the name of who did it. Those without one start with the pull request's own part in it. */
const PULL_VERB: Record<PullRequestEvent, { by: string; alone: [subject: string, verb: string] }> = {
  review_requested: { by: 'asked for your review', alone: ['Your review', 'was requested'] },
  approved: { by: 'approved it', alone: ['Someone', 'approved it'] },
  changes_requested: { by: 'asked for changes', alone: ['Someone', 'asked for changes'] },
  reviewed: { by: 'reviewed it', alone: ['Someone', 'reviewed it'] },
  commented: { by: 'commented', alone: ['Someone', 'commented'] },
  checks_failed: { by: 'made checks fail', alone: ['Checks', 'failed'] },
  merged: { by: 'merged it', alone: ['Pull request', 'was merged'] },
  closed: { by: 'closed it', alone: ['Pull request', 'was closed'] },
  opened: { by: 'opened it for your issue', alone: ['Pull request', 'was opened for your issue'] },
  auto_merge_stopped: { by: 'stopped it from merging by itself', alone: ['Merging by itself', 'was stopped'] },
}

export function describePullEvent({ event, actor }: Pick<PullRequestNotification, 'event' | 'actor'>) {
  const words = PULL_VERB[event]
  return actor === null ? { actor: words.alone[0], verb: words.alone[1] } : { actor, verb: words.by }
}

/** What happened, after "Your agent". */
const AGENT_VERB: Record<AgentNotification['event'], string> = {
  finished: 'finished its work',
  failed: 'could not finish',
  needs_you: 'needs you',
}

/** Why, or what came of it. */
export function describeRunEnd({ run }: Pick<AgentNotification, 'run'>) {
  if (run.hasUnclearPush) return 'It is not known whether a push arrived. Look at its branches.'
  if (run.verdict) return `${AGENT_VERDICT[run.verdict]}.`
  return run.endReason ? reasonText(run.endReason) : undefined
}

export const describeRun = ({ run, event }: Pick<AgentNotification, 'run' | 'event'>) =>
  run.kind === 'review' && event === 'finished' ? 'finished its review' : AGENT_VERB[event]

/** What it was about, when that is no issue that is still there. */
export const runTitle = ({ run }: Pick<AgentNotification, 'run'>) => (run.kind === 'review' ? `Review of pull request ${run.issueKey}` : `Work on ${run.issueKey}`)

export function verbFor(notification: IssueNotification) {
  if (notification.type === 'assignment') return 'assigned you'
  if (notification.type === 'mention') return 'mentioned you'
  if (notification.type === 'status') return `moved it to ${notification.target ?? 'a new status'}`
  return notification.isReply ? 'replied' : 'commented'
}

export function toItem(notification: SyncedNotification): InboxItem {
  const common = { id: notification.id, type: notification.type, time: notification.time, unread: !notification.read }
  if (notification.type === 'release') {
    const { version, url } = notification.release
    return { ...common, actor: 'Sprout', verb: 'has a new release', ref: version, title: 'Ready to install', releaseUrl: url }
  }
  if (notification.type === 'agent') {
    const { run, issue } = notification
    return {
      ...common,
      actor: 'Your agent',
      verb: describeRun(notification),
      ref: run.issueKey,
      title: issue?.title ?? (run.kind === 'review' ? runTitle(notification) : 'Deleted issue'),
      status: issue?.status,
      runId: run.id,
      excerpt: describeRunEnd(notification) ?? (run.pullRequest && run.kind === 'work' ? `Opened draft pull request #${run.pullRequest.number}.` : undefined),
    }
  }
  if (notification.type === 'pull_request') {
    const { id, state, number, title } = notification.pullRequest
    return { ...common, ...describePullEvent(notification), ref: `#${number}`, title, pull: { id, state } }
  }
  const { actor, issue, excerpt } = notification
  return {
    ...common,
    actor,
    verb: verbFor(notification),
    ref: issue.key,
    title: issue.title,
    status: issue.status,
    excerpt: notification.type === 'comment' || notification.type === 'mention' ? plainText(excerpt ?? '') : undefined,
  }
}

/** The comment or reply that a notification is about, if it is about one that has text. */
export function findComment(issue: Pick<Issue, 'activity'> | null | undefined, { eventId }: Pick<IssueNotification, 'eventId'>) {
  for (const event of issue?.activity ?? []) {
    if (event.id === eventId) return event.body ? { body: event.body } : undefined
    const reply = event.replies?.find(({ id }) => id === eventId)
    if (reply) return reply.body ? { body: reply.body, parent: event } : undefined
  }
  return undefined
}
