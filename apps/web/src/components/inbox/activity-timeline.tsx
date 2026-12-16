import {
  IconArrowBackUp,
  IconBoltFilled,
  IconCirclePlusFilled,
  IconCircleCheckFilled,
  IconCircleXFilled,
  IconEyeFilled,
  IconGitCommit,
  IconGitMerge,
  IconGitPullRequest,
  IconGitPullRequestClosed,
  IconMessageFilled,
  IconProgress,
  IconTagFilled,
  IconUserFilled,
  type Icon,
} from '@tabler/icons-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ActivityEvent, ActivityType, Attachment } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'
import { CommentComposer } from './comment-composer'
import { AttachmentList, PersonAvatar } from './detail-parts'

const EVENT: Record<
  ActivityType,
  { icon: Icon; className: string; describe: (event: ActivityEvent) => string }
> = {
  created: {
    icon: IconCirclePlusFilled,
    className: 'text-emerald-400',
    describe: () => 'created this issue',
  },
  assigned: {
    icon: IconUserFilled,
    className: 'text-muted-foreground',
    describe: (event) =>
      event.target === event.actor
        ? 'self-assigned this'
        : `assigned this to ${event.target ?? 'someone'}`,
  },
  status_changed: {
    icon: IconProgress,
    className: 'text-amber-400',
    describe: (event) => `changed the status to ${event.target ?? 'a new status'}`,
  },
  labeled: {
    icon: IconTagFilled,
    className: 'text-muted-foreground',
    describe: (event) => `added the label ${event.target ?? ''}`.trimEnd(),
  },
  pull_request_linked: {
    icon: IconGitPullRequest,
    className: 'text-muted-foreground',
    describe: (event) => `linked pull request ${event.target ?? ''}`.trimEnd(),
  },
  opened: {
    icon: IconGitPullRequest,
    className: 'text-emerald-400',
    describe: () => 'opened this pull request',
  },
  review_requested: {
    icon: IconEyeFilled,
    className: 'text-muted-foreground',
    describe: (event) => `requested a review from ${event.target ?? 'a reviewer'}`,
  },
  pushed: {
    icon: IconGitCommit,
    className: 'text-muted-foreground',
    describe: (event) => `pushed ${event.target ?? 'new commits'}`,
  },
  commented: {
    icon: IconMessageFilled,
    className: 'text-muted-foreground',
    describe: (event) => (event.target ? `commented on ${event.target}` : 'commented'),
  },
  approved: {
    icon: IconCircleCheckFilled,
    className: 'text-emerald-400',
    describe: () => 'approved these changes',
  },
  changes_requested: {
    icon: IconCircleXFilled,
    className: 'text-red-400',
    describe: () => 'requested changes',
  },
  auto_merge_enabled: {
    icon: IconBoltFilled,
    className: 'text-amber-400',
    describe: () => 'enabled auto-merge',
  },
  merged: {
    icon: IconGitMerge,
    className: 'text-violet-400',
    describe: (event) => `merged this into ${event.target ?? 'the base branch'}`,
  },
  closed: {
    icon: IconGitPullRequestClosed,
    className: 'text-red-400',
    describe: () => 'closed this pull request',
  },
}

function Thread({
  event,
  onReply,
}: {
  event: ActivityEvent
  onReply: (body: string, attachments: Attachment[]) => void
}) {
  const [replying, setReplying] = useState(false)
  const replies = event.replies ?? []

  return (
    <div className="flex flex-col gap-3 border-l pl-3">
      {replies.length > 0 && (
        <ul className="flex flex-col gap-3">
          {replies.map((reply) => (
            <li key={reply.id} className="flex flex-col gap-1">
              <p className="flex flex-wrap items-center gap-x-1.5 text-sm leading-6">
                <PersonAvatar name={reply.actor} className="size-4" />
                <span className="font-medium">{reply.actor}</span>
                <span className="text-xs text-muted-foreground">· {reply.time}</span>
              </p>
              {reply.body && (
                <p className="text-sm leading-relaxed whitespace-pre-line">{reply.body}</p>
              )}
              <AttachmentList attachments={reply.attachments} />
            </li>
          ))}
        </ul>
      )}
      {replying ? (
        <div
          className="flex flex-col gap-1"
          onKeyDown={(event) => event.key === 'Escape' && setReplying(false)}
        >
          <CommentComposer
            autoFocus
            placeholder={`Reply to ${event.actor}`}
            onSubmit={(body, attachments) => {
              onReply(body, attachments)
              setReplying(false)
            }}
          />
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setReplying(false)}
            className="self-end text-muted-foreground"
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => setReplying(true)}
          className="-ml-1.5 self-start text-muted-foreground"
        >
          <IconArrowBackUp />
          Reply
        </Button>
      )}
    </div>
  )
}

/** An issue's or pull request's history, oldest first, as a vertical timeline. */
export function ActivityTimeline({
  events,
  onReply,
}: {
  events: ActivityEvent[]
  /** Called with the id of the event being replied to. Events with text can be replied to. */
  onReply: (eventId: string, body: string, attachments: Attachment[]) => void
}) {  if (events.length === 0) {
    return <p className="text-sm text-muted-foreground">No activity yet.</p>
  }

  return (
    <ol className="flex flex-col">
      {events.map((event, index) => {
        const meta = EVENT[event.type]
        const last = index === events.length - 1
        return (
          <li key={event.id} className="flex gap-3">
            <div className="flex flex-col items-center">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
                <meta.icon aria-hidden="true" className={cn('size-3.5', meta.className)} />
              </span>
              {/* The line that joins this event to the next one. */}
              {!last && <span aria-hidden="true" className="w-px flex-1 bg-border" />}
            </div>
            <div className={cn('flex min-w-0 flex-1 flex-col gap-2', !last && 'pb-5')}>
              <p className="flex flex-wrap items-center gap-x-1.5 text-sm leading-6">
                <PersonAvatar name={event.actor} className="size-4" />
                <span className="font-medium">{event.actor}</span>
                <span className="text-muted-foreground">{meta.describe(event)}</span>
                <span className="text-xs text-muted-foreground">· {event.time}</span>
              </p>
              {event.body && (
                <p className="rounded-lg border bg-muted/30 px-3 py-2 text-sm leading-relaxed whitespace-pre-line">
                  {event.body}
                </p>
              )}
              <AttachmentList attachments={event.attachments} />
              {event.body && (
                <Thread
                  event={event}
                  onReply={(body, attachments) => onReply(event.id, body, attachments)}
                />
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
