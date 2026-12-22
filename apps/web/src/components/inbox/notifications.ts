import type { IssueNotification } from '@/lib/api/client'
import type { Issue, IssueStatus } from '@/lib/types'

export const NOTIFICATION_TYPES: { value: IssueNotification['type']; label: string }[] = [
  { value: 'assignment', label: 'Assignments' },
  { value: 'comment', label: 'Comments' },
  { value: 'status', label: 'Status changes' },
]

/** One row in the list: an issue notification from the API, shaped for display. */
export interface InboxItem {
  id: string
  type: IssueNotification['type']
  actor: string
  /** What happened, phrased to follow the actor's name ("commented", "moved to Done"). */
  verb: string
  /** Issue key. */
  ref: string
  title: string
  time: string
  unread: boolean
  status?: IssueStatus
  /** Text written by the actor, when there is some (comments): the row's preview line. */
  excerpt?: string
}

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
