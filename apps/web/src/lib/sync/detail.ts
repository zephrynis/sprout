/** An issue as its page shows it: what the copy has, with what is only read when it is opened. */
import type { ActivityEvent, Issue, PullRequestRef } from '@/lib/types'
import type { PendingText } from './pending'
import type { SyncedIssue } from './views'

/**
 * The copy has no old pull requests, so those stay as they were read. Of those it has, it knows better what they
 * are and whether they are still about the issue.
 */
function mergePulls(read: PullRequestRef[], copied: PullRequestRef[], isCopied: (id: string) => boolean) {
  const known = new Map(copied.map((pull) => [pull.id, pull]))
  const kept = read.flatMap((pull) => (isCopied(pull.id) ? (known.get(pull.id) ?? []) : pull))
  return [...copied.filter(({ id }) => !read.some((pull) => pull.id === id)), ...kept]
}

/** `read` is undefined until it has been read, or for an issue that is being created. `me` wrote what is pending. */
export function withDetail(
  issue: SyncedIssue,
  read: Issue | undefined,
  pending: PendingText | undefined,
  { me, isNew, isCopied }: { me: string; isNew: boolean; isCopied: (pullId: string) => boolean },
): SyncedIssue {
  const written = (pending?.comments ?? []).map(({ parentId, ...comment }) => ({ parentId, event: { ...comment, actor: me, isAgent: false, time: 'now' } }))
  const created: ActivityEvent = { id: 'created', type: 'created', actor: me, isAgent: false, time: 'now', replies: [] }
  const activity = (read?.activity ?? (isNew ? [created] : [])).map((event): ActivityEvent => {
    const replies = written.flatMap(({ parentId, event: reply }) => (parentId === event.id ? reply : []))
    return replies.length > 0 ? { ...event, replies: [...(event.replies ?? []), ...replies] } : event
  })
  for (const { parentId, event } of written) if (parentId === undefined) activity.push({ ...event, type: 'commented', replies: [], isUnsaved: true })
  return {
    ...issue,
    description: pending?.description ?? read?.description ?? '',
    activity,
    linkedPullRequests: read ? mergePulls(read.linkedPullRequests, issue.linkedPullRequests, isCopied) : issue.linkedPullRequests,
  }
}
