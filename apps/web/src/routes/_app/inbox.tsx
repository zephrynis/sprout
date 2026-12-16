import {
  IconArrowLeft,
  IconDots,
  IconFilterFilled,
  IconInboxFilled,
  IconMailFilled,
  IconMailOpenedFilled,
  IconSquareRoundedPlusFilled,
  IconTrashFilled,
  IconTrashXFilled,
} from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { useState, type CSSProperties } from 'react'
import { IssueDetail } from '@/components/inbox/issue-detail'
import { PullRequestDetail } from '@/components/inbox/pull-request-detail'
import { SubjectState } from '@/components/inbox/subject-state'
import { PullRequestHeader } from '@/components/inbox/pull-request-header'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useResizableWidth } from '@/hooks/use-resizable-width'
import {
  NOTIFICATION_TYPES,
  initials,
  placeholderNotifications,
  subjectRef,
  type Attachment,
  type NotificationSubject,
  type NotificationType,
} from '@/lib/inbox-data'
import { currentUserName } from '@/lib/session'
import { cn } from '@/lib/utils'
import { useUI } from '@/stores/ui'

export const Route = createFileRoute('/_app/inbox')({
  component: InboxPage,
})

function InboxPage() {
  const [notifications, setNotifications] = useState(placeholderNotifications)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = notifications.find((notification) => notification.id === selectedId)

  function open(id: string) {
    setSelectedId(id)
    setNotifications((current) =>
      current.map((notification) =>
        notification.id === id ? { ...notification, unread: false } : notification,
      ),
    )
  }

  function remove(id: string) {
    setNotifications((current) => current.filter((notification) => notification.id !== id))
    setSelectedId(null)
  }

  function markUnread(id: string) {
    setNotifications((current) =>
      current.map((notification) =>
        notification.id === id ? { ...notification, unread: true } : notification,
      ),
    )
  }

  function updateSubject(id: string, subject: NotificationSubject) {
    setNotifications((current) =>
      current.map((notification) =>
        notification.id === id ? { ...notification, subject } : notification,
      ),
    )
  }

  /** Appends a comment by the current user to whatever the notification is about. */
  function addComment(
    id: string,
    subject: NotificationSubject,
    body: string,
    attachments: Attachment[],
    /** For pull requests, the changed file the comment is about. */
    file?: string,
  ) {
    updateSubject(id, {
      ...subject,
      activity: [
        ...subject.activity,
        {
          id: crypto.randomUUID(),
          type: 'commented',
          actor: currentUserName(),
          time: 'now',
          body,
          attachments,
          target: file,
        },
      ],
    })
  }

  /** Appends a reply by the current user to the thread under one timeline event. */
  function addReply(
    id: string,
    subject: NotificationSubject,
    eventId: string,
    body: string,
    attachments: Attachment[],
  ) {
    const reply = { id: crypto.randomUUID(), actor: currentUserName(), time: 'now', body, attachments }
    updateSubject(id, {
      ...subject,
      activity: subject.activity.map((event) =>
        event.id === eventId ? { ...event, replies: [...(event.replies ?? []), reply] } : event,
      ),
    })
  }

  const [unreadOnly, setUnreadOnly] = useState(false)
  /** Types hidden by the filter menu; empty means every type is shown. */
  const [hiddenTypes, setHiddenTypes] = useState<NotificationType[]>([])
  const filtering = hiddenTypes.length > 0

  const visible = notifications.filter(
    (notification) =>
      !hiddenTypes.includes(notification.type) &&
      // Keep the open notification in the list even though opening it marked it read.
      (!unreadOnly || notification.unread || notification.id === selectedId),
  )

  function toggleType(type: NotificationType, shown: boolean) {
    setHiddenTypes((current) =>
      shown ? current.filter((hidden) => hidden !== type) : [...current, type],
    )
  }

  const openCreateIssue = useUI((state) => state.openCreateIssue)

  const listPanel = useResizableWidth({
    storageKey: 'sprout-inbox-width',
    defaultWidth: 352,
    min: 260,
    max: 640,
  })

  const hasUnread = notifications.some((notification) => notification.unread)
  const hasRead = notifications.some((notification) => !notification.unread)

  function markAllRead() {
    setNotifications((current) =>
      current.map((notification) => ({ ...notification, unread: false })),
    )
  }

  function deleteAll() {
    setNotifications([])
    setSelectedId(null)
  }

  function deleteAllRead() {
    setNotifications((current) => current.filter((notification) => notification.unread))
    // Opening a notification marks it read, so the open one is always among those removed.
    setSelectedId(null)
  }

  return (
    <div className="flex min-h-0 flex-1">
      {/* On small screens the list and the detail pane take turns filling the page. */}
      <section
        aria-label="Notifications"
        // The chosen width only applies from the md breakpoint up; below it the list fills the page.
        style={{ '--inbox-width': `${listPanel.width}px` } as CSSProperties}
        className={cn(
          'relative flex w-full shrink-0 flex-col border-r md:w-(--inbox-width)',
          selected && 'max-md:hidden',
        )}
      >
        <div
          {...listPanel.handleProps}
          aria-label="Resize inbox list"
          className={cn(
            'absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none outline-none max-md:hidden',
            // A thin line down the middle of the grab area, shown on hover, focus and while dragging.
            'after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-ring after:opacity-0 after:transition-opacity hover:after:opacity-100 focus-visible:after:opacity-100',
            listPanel.dragging && 'after:opacity-100',
          )}
        />
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-4">
          <h1 className="text-sm font-medium">Inbox</h1>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Inbox actions"
                className="text-muted-foreground"
              >
                <IconDots />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-48">
              <DropdownMenuItem disabled={!hasUnread} onSelect={markAllRead}>
                <IconMailOpenedFilled />
                Mark all as read
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!hasRead} onSelect={deleteAllRead}>
                <IconTrashFilled />
                Delete all read
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={notifications.length === 0}
                onSelect={deleteAll}
              >
                <IconTrashXFilled />
                Delete all
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="ml-auto flex items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Show unread only"
                  aria-pressed={unreadOnly}
                  onClick={() => setUnreadOnly((current) => !current)}
                  className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
                >
                  <IconMailFilled />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{unreadOnly ? 'Show all' : 'Show unread only'}</TooltipContent>
            </Tooltip>
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Filter"
                      className={cn('text-muted-foreground', filtering && 'bg-accent text-foreground')}
                    >
                      <IconFilterFilled />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Filter</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="min-w-48">
                <DropdownMenuLabel>Show</DropdownMenuLabel>
                {NOTIFICATION_TYPES.map((type) => (
                  <DropdownMenuCheckboxItem
                    key={type.value}
                    checked={!hiddenTypes.includes(type.value)}
                    onCheckedChange={(checked) => toggleType(type.value, checked)}
                    // Keep the menu open so several types can be toggled in one go.
                    onSelect={(event) => event.preventDefault()}
                  >
                    {type.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Create issue"
                  onClick={() => openCreateIssue()}
                  className="text-muted-foreground"
                >
                  <IconSquareRoundedPlusFilled />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Create issue</TooltipContent>
            </Tooltip>
          </div>
        </div>
        {visible.length === 0 && (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {notifications.length === 0
              ? 'No notifications'
              : unreadOnly && !filtering
                ? 'No unread notifications'
                : 'No notifications match these filters'}
          </p>
        )}
        <ul className="flex-1 overflow-y-auto p-1">
          {visible.map((notification) => (
            <li key={notification.id}>
              <button
                type="button"
                onClick={() => open(notification.id)}
                aria-current={notification.id === selectedId}
                className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-accent"
              >
                <Avatar className="mt-0.5 size-7">
                  <AvatarFallback className="text-[10px]">{initials(notification.actor)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'truncate text-sm',
                        notification.unread ? 'font-medium' : 'text-muted-foreground',
                      )}
                    >
                      {notification.subject.title}
                    </span>
                    {/* Unread is shown by weight and colour alone, so say it for screen readers. */}
                    {notification.unread && <span className="sr-only">Unread</span>}
                    <SubjectState subject={notification.subject} className="ml-auto" />
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="truncate">
                      {notification.actor} {notification.action} {subjectRef(notification.subject)}
                    </span>
                    <span className="ml-auto shrink-0">{notification.time}</span>
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-label="Notification detail"
        className={cn('flex min-w-0 flex-1 flex-col', !selected && 'max-md:hidden')}
      >
        {selected ? (
          <>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4 text-sm">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Back to inbox"
                onClick={() => setSelectedId(null)}
                className="md:hidden"
              >
                <IconArrowLeft />
              </Button>
              {selected.subject.kind === 'pull_request' ? (
                <PullRequestHeader
                  pullRequest={selected.subject}
                  onLabelsChange={(labels) =>
                    selected.subject.kind === 'pull_request' &&
                    updateSubject(selected.id, { ...selected.subject, labels })
                  }
                  onMarkUnread={() => markUnread(selected.id)}
                  onDelete={() => remove(selected.id)}
                />
              ) : (
                <span className="truncate text-muted-foreground">
                  {subjectRef(selected.subject)}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto">
              {selected.subject.kind === 'issue' ? (
                <IssueDetail
                  key={selected.id}
                  issue={selected.subject}
                  onChange={(patch) =>
                    selected.subject.kind === 'issue' &&
                    updateSubject(selected.id, { ...selected.subject, ...patch })
                  }
                  onAddComment={(body, attachments) =>
                    addComment(selected.id, selected.subject, body, attachments)
                  }
                  onReply={(eventId, body, attachments) =>
                    addReply(selected.id, selected.subject, eventId, body, attachments)
                  }
                />
              ) : (
                // Keyed so the tabs return to Overview when another notification is opened.
                <PullRequestDetail
                  key={selected.id}
                  pullRequest={selected.subject}
                  onChange={(pullRequest) => updateSubject(selected.id, pullRequest)}
                  onAddComment={(body, attachments, file) =>
                    addComment(selected.id, selected.subject, body, attachments, file)
                  }
                  onReply={(eventId, body, attachments) =>
                    addReply(selected.id, selected.subject, eventId, body, attachments)
                  }
                />
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            <IconInboxFilled className="size-8" />
            <p className="text-sm">
              {notifications.length === 0 ? "You're all caught up" : 'Select a notification to read it'}
            </p>
          </div>
        )}
      </section>
    </div>
  )
}
