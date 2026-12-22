import {
  IconArrowLeft,
  IconArrowUpRight,
  IconDots,
  IconFilterFilled,
  IconInboxFilled,
  IconMailFilled,
  IconMailOpenedFilled,
  IconSquareRoundedPlusFilled,
  IconTrashFilled,
  IconTrashXFilled,
} from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { PullRequestDetail } from '@/components/inbox/pull-request-detail'
import { PullRequestHeader } from '@/components/inbox/pull-request-header'
import {
  ISSUE_STATUS,
  PULL_REQUEST_STATE,
  StateIcon,
  type StateMeta,
} from '@/components/inbox/subject-state'
import { IssueView } from '@/components/issues/issue-view'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useResizableWidth } from '@/hooks/use-resizable-width'
import type { IssueNotification } from '@/lib/api/client'
import {
  notificationsQuery,
  useDeleteNotification,
  useDeleteNotifications,
  useMarkAllNotificationsRead,
  useSetNotificationRead,
} from '@/lib/api/queries'
import {
  NOTIFICATION_TYPES,
  initials,
  samplePullRequestNotifications,
  type Attachment,
  type NotificationType,
  type PullRequest,
} from '@/lib/inbox-data'
import { currentUserName } from '@/lib/session'
import { cn } from '@/lib/utils'
import { useUI } from '@/stores/ui'

export const Route = createFileRoute('/_app/inbox')({
  // The Arc trial's Inbox replaces this page.
  beforeLoad: () => {
    throw redirect({ to: '/arc/inbox', replace: true })
  },
  component: InboxPage,
})

/** One row in the list, whichever source it came from. */
interface InboxItem {
  id: string
  kind: 'issue' | 'pull_request'
  type: NotificationType
  actor: string
  title: string
  /** What happened, phrased to follow the actor's name. */
  summary: string
  time: string
  unread: boolean
  state: StateMeta
}

function describe(notification: IssueNotification) {
  const key = notification.issue.key
  if (notification.type === 'assignment') return `assigned you to ${key}`
  if (notification.type === 'status') return `moved ${key} to ${notification.target ?? 'a new status'}`
  return notification.isReply ? `replied on ${key}` : `commented on ${key}`
}

function InboxPage() {
  // Issue notifications come from the API. Pull requests are not connected to a
  // git host yet, so those entries are samples kept in this component.
  const issueNotifications = useQuery(notificationsQuery)
  const [samples, setSamples] = useState(samplePullRequestNotifications)
  const setRead = useSetNotificationRead()
  const markAllIssuesRead = useMarkAllNotificationsRead()
  const deleteNotification = useDeleteNotification()
  const deleteNotifications = useDeleteNotifications()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedIssue = issueNotifications.data?.find((item) => item.id === selectedId)
  const selectedSample = samples.find((item) => item.id === selectedId)
  const selected = selectedIssue ?? selectedSample

  const items: InboxItem[] = [
    ...(issueNotifications.data ?? []).map((notification) => ({
      id: notification.id,
      kind: 'issue' as const,
      type: notification.type,
      actor: notification.actor,
      title: notification.issue.title,
      summary: describe(notification),
      time: notification.time,
      unread: !notification.read,
      state: ISSUE_STATUS[notification.issue.status],
    })),
    ...samples.map((sample) => ({
      id: sample.id,
      kind: 'pull_request' as const,
      type: sample.type,
      actor: sample.actor,
      title: sample.pullRequest.title,
      summary: `${sample.action} #${sample.pullRequest.number}`,
      time: sample.time,
      unread: sample.unread,
      state: PULL_REQUEST_STATE[sample.pullRequest.state],
    })),
  ]

  const patchSample = (id: string, patch: Partial<(typeof samples)[number]>) =>
    setSamples((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)))

  function setUnread(item: Pick<InboxItem, 'id' | 'kind'>, unread: boolean) {
    if (item.kind === 'issue') setRead.mutate({ id: item.id, read: !unread })
    else patchSample(item.id, { unread })
  }

  function open(item: InboxItem) {
    setSelectedId(item.id)
    if (item.unread) setUnread(item, false)
  }

  function remove(item: Pick<InboxItem, 'id' | 'kind'>) {
    if (item.kind === 'issue') deleteNotification.mutate(item.id)
    else setSamples((current) => current.filter((sample) => sample.id !== item.id))
    setSelectedId(null)
  }

  const updatePullRequest = (id: string, pullRequest: PullRequest) => patchSample(id, { pullRequest })

  /** Appends a comment by the current user to a sample pull request's timeline. */
  function addComment(
    id: string,
    pullRequest: PullRequest,
    body: string,
    attachments: Attachment[],
    /** The changed file the comment is about, if any. */
    file?: string,
  ) {
    updatePullRequest(id, {
      ...pullRequest,
      activity: [
        ...pullRequest.activity,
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
    pullRequest: PullRequest,
    eventId: string,
    body: string,
    attachments: Attachment[],
  ) {
    const reply = { id: crypto.randomUUID(), actor: currentUserName(), time: 'now', body, attachments }
    updatePullRequest(id, {
      ...pullRequest,
      activity: pullRequest.activity.map((event) =>
        event.id === eventId ? { ...event, replies: [...(event.replies ?? []), reply] } : event,
      ),
    })
  }

  const [unreadOnly, setUnreadOnly] = useState(false)
  /** Types hidden by the filter menu; empty means every type is shown. */
  const [hiddenTypes, setHiddenTypes] = useState<NotificationType[]>([])
  const filtering = hiddenTypes.length > 0

  const visible = items.filter(
    (item) =>
      !hiddenTypes.includes(item.type) &&
      // Keep the open notification in the list even though opening it marked it read.
      (!unreadOnly || item.unread || item.id === selectedId),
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

  const hasUnread = items.some((item) => item.unread)
  const hasRead = items.some((item) => !item.unread)

  function markAllRead() {
    markAllIssuesRead.mutate(undefined)
    setSamples((current) => current.map((sample) => ({ ...sample, unread: false })))
  }

  function deleteAll() {
    deleteNotifications.mutate('all')
    setSamples([])
    setSelectedId(null)
  }

  function deleteAllRead() {
    deleteNotifications.mutate('read')
    setSamples((current) => current.filter((sample) => sample.unread))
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
                disabled={items.length === 0}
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
        {issueNotifications.isError && (
          <div role="alert" className="flex items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
            <span className="flex-1">Your notifications could not be loaded.</span>
            <Button variant="outline" size="xs" onClick={() => issueNotifications.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {issueNotifications.isPending && (
          <div aria-busy="true" aria-label="Loading notifications" className="flex flex-col p-1">
            {[0, 1].map((row) => (
              <div key={row} className="flex items-start gap-3 px-3 py-2.5">
                <Skeleton className="size-7 rounded-full" />
                <div className="flex flex-1 flex-col gap-2 pt-0.5">
                  <Skeleton className="h-3.5 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )}
        {visible.length === 0 && !issueNotifications.isPending && (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {items.length === 0
              ? 'No notifications'
              : unreadOnly && !filtering
                ? 'No unread notifications'
                : 'No notifications match these filters'}
          </p>
        )}
        <ul className="flex-1 overflow-y-auto p-1">
          {visible.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => open(item)}
                aria-current={item.id === selectedId}
                className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-accent"
              >
                <Avatar className="mt-0.5 size-7">
                  <AvatarFallback className="text-[10px]">{initials(item.actor)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'truncate text-sm',
                        item.unread ? 'font-medium' : 'text-muted-foreground',
                      )}
                    >
                      {item.title}
                    </span>
                    {/* Unread is shown by weight and colour alone, so say it for screen readers. */}
                    {item.unread && <span className="sr-only">Unread</span>}
                    <StateIcon state={item.state} className="ml-auto" />
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="truncate">
                      {item.actor} {item.summary}
                    </span>
                    {item.kind === 'pull_request' && (
                      <span className="shrink-0 rounded-sm border px-1 text-[10px] leading-4">Sample</span>
                    )}
                    <span className="ml-auto shrink-0">{item.time}</span>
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
              {selectedSample ? (
                <PullRequestHeader
                  pullRequest={selectedSample.pullRequest}
                  onLabelsChange={(labels) =>
                    updatePullRequest(selectedSample.id, { ...selectedSample.pullRequest, labels })
                  }
                  onMarkUnread={() => setUnread({ id: selectedSample.id, kind: 'pull_request' }, true)}
                  onDelete={() => remove({ id: selectedSample.id, kind: 'pull_request' })}
                />
              ) : (
                selectedIssue && (
                  <>
                    <span className="truncate font-medium tabular-nums">{selectedIssue.issue.key}</span>
                    <div className="ml-auto flex shrink-0 items-center gap-0.5">
                      <HeaderAction label="Open issue page" asChild>
                        <Link to="/issues/$issueKey" params={{ issueKey: selectedIssue.issue.key }}>
                          <IconArrowUpRight />
                        </Link>
                      </HeaderAction>
                      <HeaderAction
                        label="Mark as unread"
                        onClick={() => setUnread({ id: selectedIssue.id, kind: 'issue' }, true)}
                      >
                        <IconMailFilled />
                      </HeaderAction>
                      <HeaderAction
                        label="Delete notification"
                        onClick={() => remove({ id: selectedIssue.id, kind: 'issue' })}
                      >
                        <IconTrashFilled />
                      </HeaderAction>
                    </div>
                  </>
                )
              )}
            </div>
            {selectedSample ? (
              <div className="flex-1 overflow-y-auto">
                {/* Keyed so the tabs return to Overview when another notification is opened. */}
                <PullRequestDetail
                  key={selectedSample.id}
                  pullRequest={selectedSample.pullRequest}
                  onChange={(pullRequest) => updatePullRequest(selectedSample.id, pullRequest)}
                  onAddComment={(body, attachments, file) =>
                    addComment(selectedSample.id, selectedSample.pullRequest, body, attachments, file)
                  }
                  onReply={(eventId, body, attachments) =>
                    addReply(selectedSample.id, selectedSample.pullRequest, eventId, body, attachments)
                  }
                />
              </div>
            ) : (
              selectedIssue && <IssueView issueKey={selectedIssue.issue.key} />
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
            <IconInboxFilled className="size-8" />
            <p className="text-sm">
              {items.length === 0 ? "You're all caught up" : 'Select a notification to read it'}
            </p>
          </div>
        )}
      </section>
    </div>
  )
}

/** An icon button with a tooltip, for the detail pane's top bar. */
function HeaderAction({
  label,
  onClick,
  asChild,
  children,
}: {
  label: string
  onClick?: () => void
  /** Render the child (e.g. a link) as the button itself. */
  asChild?: boolean
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          asChild={asChild}
          className="text-muted-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
