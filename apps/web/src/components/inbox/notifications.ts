import type { AgentNotification, InboxNotification, IssueNotification, PullRequestEvent, PullRequestNotification } from '@/lib/api/client'
import type { Issue, IssueStatus, PullRequestState } from '@/lib/types'
import { AGENT_VERDICT, reasonText } from '@/components/agents/runs'

export const NOTIFICATION_TYPES: { value: InboxNotification['type']; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
  { value: 'pull_request', label: 'Pull requests' },
  { value: 'agent', label: 'Agents' },
]

/** One row in the list: a notification from the API, shaped for display. */
export interface InboxItem {
  id: string
  type: InboxNotification['type']
  actor: string
  /** What happened, phrased to follow the actor's name ("commented", "moved to Done"). */
  verb: string
  /** Issue key, or a pull request's number. */
  ref: string
  title: string
  time: string
  unread: boolean
  status?: IssueStatus
  /** Set for pull requests. */
  pull?: { id: string; state: PullRequestState }
  /** Set for agents: the run it is about. */
  runId?: string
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
  if (notification.type === 'status') return `moved it to ${notification.target ?? 'a new status'}`
  return notification.isReply ? 'replied' : 'commented'
}

/**
 * The comment a notification points at. Notifications carry no event id on the client, so this is the latest comment
 * (or reply, for replies) by the same person on the issue: the one that most likely triggered it.
 */
export function findComment(issue: Issue | undefined, notification: Pick<IssueNotification, 'actor' | 'isReply'>) {
  if (!issue) return undefined
  if (notification.isReply) {
    for (let index = issue.activity.length - 1; index >= 0; index--) {
      const parent = issue.activity[index]
      const replies = parent.replies ?? []
      for (let r = replies.length - 1; r >= 0; r--) {
        if (replies[r].actor === notification.actor) return { body: replies[r].body, parent }
      }
    }
    return undefined
  }
  for (let index = issue.activity.length - 1; index >= 0; index--) {
    const event = issue.activity[index]
    if (event.type === 'commented' && event.actor === notification.actor && event.body) return { body: event.body }
  }
  return undefined
}
