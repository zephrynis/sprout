import { AnimatePresence, motion } from 'motion/react'
import { rowMotion } from './row-motion'
import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  Delete02Icon,
  InboxCheckIcon,
  InboxIcon,
  Mail01Icon,
  MailOpen01Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import { Button } from '@/components/arc-v2/button/button'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import menuStyles from '@/components/arc-v2/dropdown-menu/dropdown-menu.module.css'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Icon } from '@/components/arc-v2/lib/icons'
import SegmentedControl from '@/components/arc-v2/segmented-control/segmented-control'
import { Tooltip } from '@/components/arc-v2/tooltip/tooltip'
import { useResizableWidth } from '@/hooks/use-resizable-width'
import { NotFoundError, type IssueNotification } from '@/lib/api/client'
import {
  issueQuery,
  notificationsQuery,
  teamsQuery,
  useDeleteNotification,
  useDeleteNotifications,
  useMarkAllNotificationsRead,
  useSetNotificationRead,
} from '@/lib/api/queries'
import { NOTIFICATION_TYPES, type Issue, type IssueStatus } from '@/lib/inbox-data'
import { currentUserName } from '@/lib/session'
import { ISSUE_STATUS_LABEL, PRIORITY_LABEL, PriorityGlyph, StatusGlyph } from './arc-issue-meta'
import { FilterButton, MultiMenu } from './arc-issue-menus'
import { ArcNewIssueDialog } from './arc-new-issue-dialog'
import issueStyles from './arc-issues.module.css'
import styles from './arc-inbox.module.css'

/** One row in the list: an issue notification from the API, shaped for display. */
interface InboxItem {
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
  /** Text written by the actor, when there is some (comments, reviews): the row's preview line. */
  excerpt?: string
}

type Show = 'all' | 'unread'

/** Filterable types: only those the notifications API returns (review requests need a git host). */
const INBOX_TYPES = NOTIFICATION_TYPES.filter((type) => type.value !== 'review')

/** Phones open an issue straight away; wider screens preview it first. */
const PHONE_QUERY = '(max-width: 767px)'
const isPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches

/** Issues fetched to show comment text in the list; the rest show it once opened. */
const EXCERPT_FETCH_LIMIT = 24

function verbFor(notification: IssueNotification) {
  if (notification.type === 'assignment') return 'assigned you'
  if (notification.type === 'status') return `moved it to ${notification.target ?? 'a new status'}`
  return notification.isReply ? 'replied' : 'commented'
}

/**
 * The comment a notification points at. Notifications carry no event id on the client, so this is the latest comment
 * (or reply, for replies) by the same person on the issue: the one that most likely triggered it.
 */
function findComment(issue: Issue | undefined, notification: Pick<IssueNotification, 'actor' | 'isReply'>) {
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

/* Small pieces */

function ActionMenu({ label, children, trigger }: { label: string; children: ReactNode; trigger: ReactNode }) {
  return (
    <Menu.Root>
      <Tooltip content={label}>
        <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Content
          className={`${menuStyles.menu} ${styles.menu}`}
          align="end"
          sideOffset={6}
          collisionPadding={12}
          loop
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

function ActionItem({
  icon,
  children,
  onSelect,
  disabled,
  danger,
}: {
  icon: ReactNode
  children: ReactNode
  onSelect: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <Menu.Item
      className={`${menuStyles.item} ${styles.menuItem}`}
      data-danger={danger || undefined}
      onSelect={onSelect}
      disabled={disabled}
    >
      <span className={menuStyles.icon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.menuLabel}>{children}</span>
    </Menu.Item>
  )
}

/** A quiet square icon button with a tooltip, for the preview's top bar. */
function BarButton({ label, icon, onClick }: { label: string; icon: typeof Mail01Icon; onClick: () => void }) {
  return (
    <Tooltip content={label}>
      <button type="button" className={styles.iconButton} aria-label={label} onClick={onClick}>
        <Icon icon={icon} size={16} />
      </button>
    </Tooltip>
  )
}

function ItemGlyph({ item }: { item: InboxItem }) {
  return item.status ? <StatusGlyph status={item.status} className={`${issueStyles.glyph} ${styles.rowGlyph}`} /> : null
}

/* List */

function Row({
  item,
  selected,
  onOpen,
  onSetUnread,
  onDelete,
  onOpenIssue,
}: {
  item: InboxItem
  selected: boolean
  onOpen: () => void
  onSetUnread: (unread: boolean) => void
  onDelete: () => void
  onOpenIssue: () => void
}) {
  return (
    <motion.li {...rowMotion} className={styles.row} data-unread={item.unread || undefined} data-selected={selected || undefined}>
      <button
        type="button"
        className={styles.rowButton}
        aria-current={selected || undefined}
        aria-label={`${item.unread ? 'Unread: ' : ''}${item.actor} ${item.verb}, ${item.ref} ${item.title}, ${item.time === 'now' ? 'just now' : `${item.time} ago`}`}
        onClick={onOpen}
        onDoubleClick={onOpenIssue}
      >
        <span className={styles.unreadDot} aria-hidden="true" />
        <Avatar name={item.actor} size="sm" className={styles.rowAvatar} aria-hidden="true" />
        <span className={styles.rowBody}>
          <span className={styles.rowTop}>
            <span className={styles.rowEvent}>
              <span className={styles.rowActor}>{item.actor}</span> {item.verb}
            </span>
            <span className={styles.rowTime}>{item.time}</span>
          </span>
          <span className={styles.rowSubject}>
            <ItemGlyph item={item} />
            <span className={styles.rowRef}>{item.ref}</span>
            <span className={styles.rowTitle}>{item.title}</span>
          </span>
          {item.excerpt && <span className={styles.rowExcerpt}>{item.excerpt}</span>}
        </span>
      </button>
      <ActionMenu
        label="Notification actions"
        trigger={
          <button type="button" className={styles.rowMore} aria-label={`Actions for ${item.ref}`}>
            <Icon icon={MoreHorizontalIcon} size={16} />
          </button>
        }
      >
        <ActionItem icon={<Icon icon={ArrowUpRight01Icon} size={16} />} onSelect={onOpenIssue}>
          Open issue
        </ActionItem>
        <ActionItem
          icon={<Icon icon={item.unread ? MailOpen01Icon : Mail01Icon} size={16} />}
          onSelect={() => onSetUnread(!item.unread)}
        >
          {item.unread ? 'Mark as read' : 'Mark as unread'}
        </ActionItem>
        <ActionItem icon={<Icon icon={Delete02Icon} size={16} />} onSelect={onDelete} danger>
          Delete notification
        </ActionItem>
      </ActionMenu>
    </motion.li>
  )
}

function LoadingRows() {
  return (
    <ul className={styles.rows} aria-busy="true" aria-label="Loading notifications">
      {[72, 58, 80, 64, 50].map((width, index) => (
        <li key={index} className={`${styles.row} ${styles.rowPlaceholder}`} aria-hidden="true">
          <span className={styles.rowButton}>
            <span className={styles.unreadDot} />
            <span className={styles.placeholderAvatar} />
            <span className={styles.rowBody}>
              <span className={styles.rowTop}>
                <span className={styles.placeholder} style={{ width: `${width - 18}%` }} />
              </span>
              <span className={styles.placeholder} style={{ width: `${width}%` }} />
              {index % 2 === 0 && <span className={styles.placeholder} style={{ width: `${width + 10}%` }} />}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Moves focus between rows with the arrow keys, Home and End, as in a listbox. */
function onListKeyDown(event: KeyboardEvent<HTMLUListElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'j', 'k']
  if (!keys.includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return
  const target = event.target as HTMLElement
  if (!target.classList.contains(styles.rowButton)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(`.${styles.rowButton}`))
  const index = buttons.indexOf(target)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowDown' || event.key === 'j'
          ? Math.min(buttons.length - 1, index + 1)
          : Math.max(0, index - 1)
  event.preventDefault()
  buttons[next]?.focus()
}

/* Preview */

function PreviewBar({ onBack, children, actions }: { onBack: () => void; children: ReactNode; actions: ReactNode }) {
  return (
    <div className={styles.previewBar}>
      <button type="button" className={styles.back} onClick={onBack} aria-label="Back to inbox">
        <Icon icon={ArrowLeft01Icon} size={16} />
        <span className={styles.backText}>Inbox</span>
      </button>
      <div className={styles.previewCrumb}>{children}</div>
      <div className={styles.previewActions}>{actions}</div>
    </div>
  )
}

function EventHeader({ actor, verb, time }: { actor: string; verb: string; time: string }) {
  return (
    <div className={styles.event}>
      <Avatar name={actor} size="sm" className={styles.eventAvatar} />
      <p className={styles.eventText}>
        <span className={styles.eventActor}>{actor}</span> {verb}
        <span className={styles.eventTime}> · {time === 'now' ? 'just now' : `${time} ago`}</span>
      </p>
    </div>
  )
}

function describeEvent(event: Issue['activity'][number]) {
  switch (event.type) {
    case 'created':
      return 'created the issue'
    case 'assigned':
      if (!event.target) return 'changed the assignee'
      return event.target === currentUserName() ? 'assigned you' : `assigned ${event.target}`
    case 'status_changed':
      return `moved it to ${event.target ?? 'a new status'}`
    case 'labeled':
      return event.target ? `added ${event.target}` : 'changed the labels'
    case 'commented':
      return 'commented'
    default:
      return 'updated the issue'
  }
}

/** The last few things that happened on the issue, newest first, so the pane shows the conversation around the event. */
function RecentActivity({ issue }: { issue: Issue }) {
  const events = issue.activity.slice(-4).reverse()
  if (events.length === 0) return null
  const more = issue.activity.length - events.length
  return (
    <section className={styles.recent} aria-labelledby="inbox-recent">
      <h3 id="inbox-recent" className={styles.recentTitle}>
        Recent activity
      </h3>
      <ol className={styles.recentList}>
        {events.map((event) => (
          <li key={event.id} className={styles.recentItem}>
            <Avatar name={event.actor} size="sm" className={styles.metaAvatar} />
            <span className={styles.recentText}>
              <span className={styles.recentLine}>
                <span className={styles.recentActor}>{event.actor}</span> {describeEvent(event)}
                {(event.replies?.length ?? 0) > 0 && (
                  <span className={styles.recentTime}>
                    {' '}
                    · {event.replies!.length} {event.replies!.length === 1 ? 'reply' : 'replies'}
                  </span>
                )}
              </span>
              {event.body && <span className={styles.recentBody}>{event.body}</span>}
            </span>
            <span className={styles.recentTime}>{event.time}</span>
          </li>
        ))}
      </ol>
      {more > 0 && (
        <p className={styles.recentMore}>
          {more} earlier {more === 1 ? 'event' : 'events'} on the issue page
        </p>
      )}
    </section>
  )
}

function IssuePreview({
  notification,
  onBack,
  onMarkUnread,
  onDelete,
}: {
  notification: IssueNotification
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const key = notification.issue.key
  const issue = useQuery(issueQuery(key))
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue.data?.teamId)
  const comment = notification.type === 'comment' ? findComment(issue.data, notification) : undefined
  const missing = issue.error instanceof NotFoundError
  const status = issue.data?.status ?? notification.issue.status

  const openIssue = (
    <Link to="/issues/$issueKey" params={{ issueKey: key }} className={styles.openIssue} data-arc-primary="">
      <span>Open issue</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </Link>
  )

  let event: ReactNode
  if (notification.type === 'comment') {
    event = (
      <>
        <EventHeader
          actor={notification.actor}
          verb={notification.isReply ? 'replied' : 'commented'}
          time={notification.time}
        />
        {comment?.parent && (
          <p className={styles.replyTo}>
            In reply to <span className={styles.replyToName}>{comment.parent.actor}</span>
            {comment.parent.body && <span className={styles.replyToBody}>: {comment.parent.body}</span>}
          </p>
        )}
        {comment ? (
          <blockquote className={styles.quote}>{comment.body}</blockquote>
        ) : issue.isPending ? (
          <div className={styles.quote} aria-hidden="true">
            <span className={styles.placeholder} style={{ width: '86%' }} />
            <span className={styles.placeholder} style={{ width: '60%' }} />
          </div>
        ) : null}
      </>
    )
  } else if (notification.type === 'status') {
    const target = notification.target
    const targetStatus = Object.entries(ISSUE_STATUS_LABEL).find(([, label]) => label === target)?.[0] as
      IssueStatus | undefined
    event = (
      <>
        <EventHeader actor={notification.actor} verb="changed the status" time={notification.time} />
        <p className={styles.change}>
          {targetStatus && <StatusGlyph status={targetStatus} className={issueStyles.glyph} />}
          <span>Moved to {target ?? 'a new status'}</span>
        </p>
      </>
    )
  } else {
    event = <EventHeader actor={notification.actor} verb="assigned this issue to you" time={notification.time} />
  }

  return (
    <>
      <PreviewBar
        onBack={onBack}
        actions={
          <>
            <BarButton label="Mark as unread" icon={Mail01Icon} onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} onClick={onDelete} />
            {!missing && openIssue}
          </>
        }
      >
        <StatusGlyph status={status} className={issueStyles.glyph} />
        {team && <span className={styles.crumbTeam}>{team.name}</span>}
        {team && (
          <span className={styles.crumbSep} aria-hidden="true">
            /
          </span>
        )}
        <span className={styles.crumbKey}>{key}</span>
      </PreviewBar>

      <div className={styles.previewScroll}>
        <article className={styles.previewBody} aria-label={`${key}: ${notification.issue.title}`}>
          <section className={styles.eventBlock} aria-label="What happened">
            {event}
          </section>

          {missing ? (
            <div className={styles.previewNote}>
              <Icon icon={Search01Icon} size={16} />
              <p>This issue no longer exists. It may have been deleted.</p>
            </div>
          ) : issue.isError ? (
            <div className={styles.previewNote} role="alert">
              <Icon icon={AlertCircleIcon} size={16} />
              <p>The issue could not be loaded.</p>
              <Button size="sm" variant="secondary" onClick={() => void issue.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <section className={styles.issue} aria-label="Issue">
              <h2 className={styles.issueTitle}>{issue.data?.title ?? notification.issue.title}</h2>
              {issue.data ? (
                <>
                  <dl className={styles.meta}>
                    <div className={styles.metaItem}>
                      <dt>Status</dt>
                      <dd>
                        <StatusGlyph status={issue.data.status} className={issueStyles.glyph} />
                        {ISSUE_STATUS_LABEL[issue.data.status]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Priority</dt>
                      <dd>
                        <PriorityGlyph priority={issue.data.priority} className={issueStyles.glyph} />
                        {PRIORITY_LABEL[issue.data.priority]}
                      </dd>
                    </div>
                    <div className={styles.metaItem}>
                      <dt>Assignee</dt>
                      <dd>
                        {issue.data.assignee ? (
                          <>
                            <Avatar name={issue.data.assignee.name} size="sm" className={styles.metaAvatar} />
                            {issue.data.assignee.name}
                          </>
                        ) : (
                          'Unassigned'
                        )}
                      </dd>
                    </div>
                    {issue.data.project && (
                      <div className={styles.metaItem}>
                        <dt>Project</dt>
                        <dd>{issue.data.project.name}</dd>
                      </div>
                    )}
                  </dl>
                  {issue.data.labels.length > 0 && (
                    <ul className={styles.labels} aria-label="Labels">
                      {issue.data.labels.map((label) => (
                        <li key={label.id} className={styles.label}>
                          {label.name}
                        </li>
                      ))}
                    </ul>
                  )}
                  {issue.data.description ? (
                    <p className={styles.description}>{issue.data.description}</p>
                  ) : (
                    <p className={styles.descriptionEmpty}>No description.</p>
                  )}
                  <RecentActivity issue={issue.data} />
                </>
              ) : (
                <div className={styles.issueLoading} aria-busy="true" aria-label="Loading issue">
                  <span className={styles.placeholder} style={{ width: '70%' }} />
                  <span className={styles.placeholder} style={{ width: '92%' }} />
                  <span className={styles.placeholder} style={{ width: '84%' }} />
                </div>
              )}
              <div className={styles.issueFooter}>{openIssue}</div>
            </section>
          )}
        </article>
      </div>
    </>
  )
}

/* Page */

/** Arc version of the Inbox: notifications on the left, the selected one previewed on the right. */
export function ArcInboxPage({ onOpenNavigation }: { onOpenNavigation: () => void }) {
  const navigate = useNavigate()
  // The list is exactly what the API returns: the same query (and so the same unread count) as the sidebar and drawer.
  const notifications = useQuery(notificationsQuery)
  const setRead = useSetNotificationRead()
  const markAllIssuesRead = useMarkAllNotificationsRead()
  const deleteNotification = useDeleteNotification()
  const deleteNotifications = useDeleteNotifications()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [show, setShow] = useState<Show>('all')
  /** Types to keep; empty means every type. */
  const [types, setTypes] = useState<string[]>([])
  const [creating, setCreating] = useState(false)
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState(false)

  const listPanel = useResizableWidth({
    storageKey: 'sprout.arc.inbox.width',
    defaultWidth: 480,
    min: 340,
    max: 720,
  })

  const issueNotifications = notifications.data ?? []

  // Comment text for the list's preview lines comes from each issue's activity. Shares the cache with the preview pane
  // and the issue page, so opening one of these is instant.
  const commentKeys = useMemo(
    () =>
      Array.from(new Set(issueNotifications.filter((n) => n.type === 'comment').map((n) => n.issue.key))).slice(
        0,
        EXCERPT_FETCH_LIMIT,
      ),
    [issueNotifications],
  )
  const commentIssues = useQueries({
    queries: commentKeys.map((key) => ({
      ...issueQuery(key),
      staleTime: 60_000,
      retry: false,
    })),
  })
  const issuesByKey = new Map<string, Issue>()
  commentIssues.forEach((query) => query.data && issuesByKey.set(query.data.key, query.data))

  // The API's own order (newest first).
  const items: InboxItem[] = issueNotifications.map((notification) => ({
    id: notification.id,
    type: notification.type,
    actor: notification.actor,
    verb: verbFor(notification),
    ref: notification.issue.key,
    title: notification.issue.title,
    time: notification.time,
    unread: !notification.read,
    status: notification.issue.status,
    excerpt:
      notification.type === 'comment'
        ? findComment(issuesByKey.get(notification.issue.key), notification)?.body
        : undefined,
  }))

  const selectedIssue = issueNotifications.find((item) => item.id === selectedId)
  const selected = selectedIssue

  function setUnread(id: string, unread: boolean) {
    setRead.mutate({ id, read: !unread })
  }

  function remove(id: string) {
    deleteNotification.mutate(id)
    if (id === selectedId) setSelectedId(null)
  }

  function openIssue(item: InboxItem) {
    if (item.unread) setUnread(item.id, false)
    void navigate({
      to: '/issues/$issueKey',
      params: { issueKey: item.ref },
    })
  }

  function open(item: InboxItem) {
    // Phones have no room for a preview: an issue opens on its own page.
    if (isPhone()) return openIssue(item)
    setSelectedId(item.id)
    if (item.unread) setUnread(item.id, false)
  }

  function markAllRead() {
    markAllIssuesRead.mutate(undefined)
  }

  function deleteAllRead() {
    deleteNotifications.mutate('read')
    // Opening a notification marks it read, so the open one is always among those removed.
    setSelectedId(null)
  }

  function deleteAll() {
    deleteNotifications.mutate('all')
    setSelectedId(null)
    setConfirmingDeleteAll(false)
  }

  const typeFilter = types.length > 0
  const visible = items.filter(
    (item) =>
      (!typeFilter || types.includes(item.type)) &&
      // Keep the open notification in the list even though opening it marked it read.
      (show === 'all' || item.unread || item.id === selectedId),
  )
  const unreadCount = items.filter((item) => item.unread).length
  const hasRead = items.some((item) => !item.unread)
  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1
    return counts
  }, [items])

  const loading = notifications.isPending
  const failed = notifications.isError && !notifications.data
  /** Counts and bulk actions only mean something once the API has answered with a list. */
  const ready = !loading && !failed

  let list: ReactNode
  if (loading) {
    list = <LoadingRows />
  } else if (failed) {
    list = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={AlertCircleIcon} size={20} />}
        title="Notifications could not be loaded"
        description="Check your connection, then try again."
        action={
          <Button size="sm" variant="secondary" onClick={() => void notifications.refetch()}>
            Try again
          </Button>
        }
      />
    )
  } else if (items.length === 0) {
    list = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={InboxCheckIcon} size={20} />}
        title="You're all caught up"
        description="Assignments, comments and status changes on your issues show up here."
      />
    )
  } else if (visible.length === 0) {
    const onlyUnread = show === 'unread' && !typeFilter
    list = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={onlyUnread ? InboxCheckIcon : Search01Icon} size={20} />}
        title={onlyUnread ? 'No unread notifications' : 'No notifications match'}
        description={
          onlyUnread
            ? 'Everything here has been read.'
            : show === 'unread'
              ? 'Nothing unread of these types.'
              : 'Nothing of these types.'
        }
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setShow('all')
              setTypes([])
            }}
          >
            {onlyUnread ? 'Show all' : 'Clear filters'}
          </Button>
        }
      />
    )
  } else {
    list = (
      <ul className={styles.rows} aria-label="Notifications" onKeyDown={onListKeyDown}>
        <AnimatePresence initial={false} mode="popLayout">
          {visible.map((item) => (
            <Row
              key={item.id}
              item={item}
              selected={item.id === selectedId}
              onOpen={() => open(item)}
              onSetUnread={(unread) => setUnread(item.id, unread)}
              onDelete={() => remove(item.id)}
              onOpenIssue={() => openIssue(item)}
            />
          ))}
        </AnimatePresence>
      </ul>
    )
  }

  let preview: ReactNode
  if (selectedIssue) {
    preview = (
      <IssuePreview
        key={selectedIssue.id}
        notification={selectedIssue}
        onBack={() => setSelectedId(null)}
        onMarkUnread={() => setUnread(selectedIssue.id, true)}
        onDelete={() => remove(selectedIssue.id)}
      />
    )
  } else {
    preview = (
      <div className={styles.previewEmpty}>
        <span className={styles.previewEmptyIcon} aria-hidden="true">
          <Icon icon={InboxIcon} size={20} />
        </span>
        <p className={styles.previewEmptyTitle}>
          {loading
            ? 'Loading your inbox'
            : failed
              ? 'Inbox unavailable'
              : items.length === 0
                ? 'Nothing to read'
                : 'Select a notification'}
        </p>
        {ready && items.length > 0 && (
          <p className={styles.previewEmptyText}>What changed and its issue appear here.</p>
        )}
      </div>
    )
  }

  return (
    <div className={styles.page} data-selected={selected ? '' : undefined}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className={styles.menuButton}
            aria-label="Open navigation"
            onClick={onOpenNavigation}
          >
            <Icon icon={Menu01Icon} size={18} />
          </Button>
          <h1 className={styles.title}>Inbox</h1>
          {ready && (
            <span className={styles.titleCount} aria-live="polite">
              {unreadCount > 0 ? `${unreadCount} unread` : 'All read'}
            </span>
          )}
        </div>
        <div className={styles.actions}>
          <Button
            size="sm"
            variant="secondary"
            className={styles.markAll}
            aria-label="Mark all read"
            disabled={!ready || unreadCount === 0}
            onClick={markAllRead}
          >
            <Icon icon={MailOpen01Icon} size={16} />
            <span className={styles.markAllText}>Mark all read</span>
          </Button>
          <ActionMenu
            label="Inbox actions"
            trigger={
              <button type="button" className={styles.headerIcon} aria-label="Inbox actions">
                <Icon icon={MoreHorizontalIcon} size={18} />
              </button>
            }
          >
            <ActionItem
              icon={<Icon icon={MailOpen01Icon} size={16} />}
              onSelect={markAllRead}
              disabled={!ready || unreadCount === 0}
            >
              Mark all as read
            </ActionItem>
            <Menu.Separator className={menuStyles.separator} />
            <ActionItem
              icon={<Icon icon={Delete02Icon} size={16} />}
              onSelect={deleteAllRead}
              disabled={!ready || !hasRead}
            >
              Delete all read
            </ActionItem>
            <ActionItem
              icon={<Icon icon={Delete02Icon} size={16} />}
              onSelect={() => setConfirmingDeleteAll(true)}
              disabled={!ready || items.length === 0}
              danger
            >
              Delete all
            </ActionItem>
          </ActionMenu>
          <Tooltip content="New issue">
            <button
              type="button"
              className={styles.headerIcon}
              aria-label="New issue"
              onClick={() => setCreating(true)}
            >
              <Icon icon={PlusSignIcon} size={18} />
            </button>
          </Tooltip>
        </div>
      </header>

      <div className={styles.toolbar}>
        <SegmentedControl
          label="Show"
          className={styles.segments}
          value={show}
          onValueChange={(value) => setShow(value as Show)}
          options={[
            {
              value: 'all',
              label: 'All',
              accessory: ready ? <span className={styles.segmentCount}>{items.length}</span> : undefined,
            },
            {
              value: 'unread',
              label: 'Unread',
              accessory: ready ? <span className={styles.segmentCount}>{unreadCount}</span> : undefined,
            },
          ]}
        />
        <div className={styles.filters}>
          <MultiMenu
            label="Type"
            options={INBOX_TYPES.map((type) => ({
              value: type.value,
              label: type.label,
              count: ready ? (typeCounts[type.value] ?? 0) : undefined,
            }))}
            value={types}
            onChange={setTypes}
            trigger={<FilterButton label="Type" active={types.length} />}
          />
          {typeFilter && (
            <button
              type="button"
              className={styles.clearFilters}
              aria-label="Clear filters"
              onClick={() => setTypes([])}
            >
              <span className={styles.clearText}>Clear</span>
              <Icon icon={Cancel01Icon} size={16} className={styles.clearIcon} />
            </button>
          )}
        </div>
      </div>

      {notifications.isError && notifications.data && (
        <p role="alert" className={styles.alert}>
          <Icon icon={AlertCircleIcon} size={16} />
          <span>Your inbox could not be refreshed.</span>
          <button type="button" className={styles.alertAction} onClick={() => void notifications.refetch()}>
            Try again
          </button>
        </p>
      )}

      <div className={styles.split} style={{ '--list-width': `${listPanel.width}px` } as CSSProperties}>
        <section className={styles.listColumn} aria-label="Notifications">
          <div key={show} className={styles.listFrame}>{list}</div>
          <div
            {...listPanel.handleProps}
            aria-label="Resize notification list"
            className={styles.resize}
            data-dragging={listPanel.dragging || undefined}
          />
        </section>
        <section className={styles.previewFrame} aria-label="Notification preview">
          {preview}
        </section>
      </div>

      <ArcNewIssueDialog open={creating} onOpenChange={setCreating} />

      <Dialog open={confirmingDeleteAll} onOpenChange={setConfirmingDeleteAll}>
        <DialogContent
          title="Delete all notifications?"
          description="This removes every notification in your inbox, read or not. The issues themselves are not changed."
          className={styles.confirm}
        >
          <div className={styles.confirmActions}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingDeleteAll(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" size="sm" onClick={deleteAll}>
              Delete all
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
