import {
  Cancel01Icon,
  Delete02Icon,
  InboxCheckIcon,
  InboxIcon,
  MailOpen01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useRouter } from '@tanstack/react-router'
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'

import { useChangeIssues } from '@/components/issues/change-issues'
import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { useIssueShortcuts } from '@/components/issues/use-issue-shortcuts'
import { ListPage, listToolbar } from '@/components/page/list-page'
import { ActionItem, ActionMenu, ActionSeparator } from '@/components/ui/action-menu'
import { Button } from '@/components/ui/button/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState, InlineError } from '@/components/ui/error-state'
import { FilterButton } from '@/components/ui/filter-button'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useResizableWidth } from '@/hooks/use-resizable-width'
import { useShortcut } from '@/lib/shortcuts'
import {
  useDeleteNotification,
  useDeleteNotifications,
  useIssue,
  useMarkAllNotificationsRead,
  useNotifications,
  useSetNotificationRead,
  useSyncStatus,
} from '@/lib/sync'
import styles from './inbox-page.module.css'
import { NotificationList, NotificationListLoading } from './notification-list'
import { NOTIFICATION_TYPES, toItem, type InboxItem } from './notifications'
import { ReleasePreview } from './release-preview'
import { RunPreview } from './run-preview'

// These bring what is needed to show Markdown, which is a third of this page and not needed for the list.
const IssuePreview = lazy(() => import('./issue-preview').then((module) => ({ default: module.IssuePreview })))
const PullPreview = lazy(() => import('./pull-preview').then((module) => ({ default: module.PullPreview })))

type Show = 'all' | 'unread'

/** Phones open an issue straight away; wider screens preview it first. */
const PHONE_QUERY = '(max-width: 767px)'
const isPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches

/** More rows than this would slow the page down. */
const LISTED = 200

/** How long a notification that was moved onto has to be open to count as read, in milliseconds. */
const READ_AFTER = 300

/** What was open, and where in the browser's history that was, for whoever comes back from the full page. */
let lastOpen: { id: string | null; index: number } | null = null

/** The inbox: notifications on the left, the selected one previewed on the right. */
export function InboxPage() {
  const { navigate, history } = useRouter()
  const sync = useSyncStatus()
  const notifications = useNotifications()
  const setRead = useSetNotificationRead()
  // Not worth a word if it fails: nobody asked for it.
  const markRead = useSetNotificationRead({ isSilent: true })
  const markAllIssuesRead = useMarkAllNotificationsRead()
  const deleteNotification = useDeleteNotification()
  const deleteNotifications = useDeleteNotifications()
  const { rememberFinal } = useChangeIssues()

  const [selectedId, setSelectedId] = useState(() =>
    lastOpen?.index === history.location.state.__TSR_index ? lastOpen.id : null,
  )
  const [show, setShow] = useState<Show>('all')
  /** Types to keep; empty means every type. */
  const [types, setTypes] = useState<string[]>([])
  const [creating, setCreating] = useState(false)
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState(false)
  const listFrame = useRef<HTMLDivElement>(null)
  const previewFrame = useRef<HTMLElement>(null)
  const readTimer = useRef(0)

  const listPanel = useResizableWidth({
    storageKey: 'sprout.inbox.width',
    defaultWidth: 480,
    min: 340,
    max: 720,
  })

  const items = useMemo(() => (notifications ?? []).map(toItem), [notifications])
  const selected = notifications?.find((item) => item.id === selectedId)

  const typeFilter = types.length > 0
  const isVisible = (item: InboxItem) =>
    (!typeFilter || types.includes(item.type)) &&
    // Keep the open notification in the list even though opening it marked it read.
    (show === 'all' || item.unread || item.id === selectedId)
  const visible = items.filter(isVisible)
  /** What the keys go through: also the open one where a filter hides it, as that is where they go on from. */
  const order = items.filter((item) => item.id === selectedId || isVisible(item)).slice(0, LISTED)
  const at = order.findIndex((item) => item.id === selectedId)
  const current = at === -1 ? undefined : order[at]

  function setUnread(id: string, unread: boolean) {
    if (id === selectedId) clearTimeout(readTimer.current)
    setRead.mutate({ id, read: !unread })
  }

  function markOpened(item: InboxItem) {
    if (item.unread) markRead.mutate({ id: item.id, read: true })
  }

  function select(id: string | null) {
    clearTimeout(readTimer.current)
    setSelectedId(id)
    lastOpen = { id, index: history.location.state.__TSR_index }
  }

  function focusRow(id: string) {
    const row = listFrame.current?.querySelector(`[data-id="${CSS.escape(id)}"]`)
    row?.querySelector('button')?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }

  /** Opens another notification, or none, and puts the focus on its row, or on the row of the one that was open. */
  function moveTo(item?: InboxItem) {
    flushSync(() => select(item?.id ?? null))
    const id = item?.id ?? selectedId
    if (id) focusRow(id)
    if (item) readTimer.current = window.setTimeout(() => markOpened(item), READ_AFTER)
  }

  function move(step: 1 | -1) {
    // Phones have no preview to move.
    if (order.length === 0 || isPhone()) return false
    const next = current ? order[at + step] : order.at(step > 0 ? 0 : -1)
    if (next) moveTo(next)
  }

  function remove(id: string) {
    if (id === selectedId) moveTo(order[at + 1] ?? order[at - 1])
    deleteNotification.mutateAsync(id).catch(rememberFinal('A deleted notification cannot be brought back.'))
  }

  function openIssue(item: InboxItem) {
    markOpened(item)
    if (item.releaseUrl) return void window.open(item.releaseUrl, '_blank', 'noopener,noreferrer')
    if (item.runId) return void navigate({ to: '/runs/$runId', params: { runId: item.runId } })
    if (item.pull) return void navigate({ to: '/pull-requests/$pullRequestId', params: { pullRequestId: item.pull.id } })
    void navigate({
      to: '/issues/$issueKey',
      params: { issueKey: item.ref },
    })
  }

  function open(item: InboxItem) {
    // Phones have no room for a preview: an issue opens on its own page.
    if (isPhone()) return openIssue(item)
    select(item.id)
    markOpened(item)
  }

  function markAllRead() {
    markAllIssuesRead.mutateAsync().catch(rememberFinal('Marking everything as read cannot be undone.'))
  }

  function deleteAllRead() {
    deleteNotifications.mutateAsync('read').catch(rememberFinal('Deleted notifications cannot be brought back.'))
    if (selected?.read) select(null)
  }

  function deleteAll() {
    deleteNotifications.mutateAsync('all').catch(rememberFinal('Deleted notifications cannot be brought back.'))
    select(null)
    setConfirmingDeleteAll(false)
  }

  /** In an open preview the arrow keys are for reading on. */
  const isReading = (event?: KeyboardEvent) =>
    current && event?.key.startsWith('Arrow') && !listFrame.current?.contains(document.activeElement)
  useShortcut('next', (event) => !isReading(event) && move(1))
  useShortcut('previous', (event) => !isReading(event) && move(-1))
  useShortcut('open', () => (current ? openIssue(current) : false))
  /** The row someone moved to with Tab, or else the open one. */
  function focused() {
    const id = document.activeElement?.closest<HTMLElement>('[data-id]')?.dataset.id
    return order.find((item) => item.id === id) ?? current
  }
  useShortcut('toggleRead', () => {
    const item = focused()
    if (!item) return false
    setUnread(item.id, !item.unread)
  })
  useShortcut('remove', () => {
    const item = focused()
    if (!item) return false
    const index = order.indexOf(item)
    const neighbour = order[index + 1] ?? order[index - 1]
    if (item !== current && neighbour) focusRow(neighbour.id)
    remove(item.id)
  })
  useShortcut('back', () => (current ? moveTo() : false))

  const openedIssue = useIssue(selected && 'issue' in selected && selected.type !== 'agent' ? selected.issue.key : '')
  useIssueShortcuts(
    () => (openedIssue ? [openedIssue] : []),
    (field) => previewFrame.current?.querySelector(`[data-field="${field}"]`) ?? previewFrame.current?.querySelector('dl > div'),
  )

  useEffect(() => {
    if (selectedId) focusRow(selectedId)
    return () => clearTimeout(readTimer.current)
    // Only when the page appears, with what was open when it was left.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [])

  const unreadCount = items.filter((item) => item.unread).length
  const hasRead = items.some((item) => !item.unread)
  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1
    return counts
  }, [items])

  /** Counts and bulk actions only mean something once there is a list. */
  const ready = notifications !== undefined
  const failed = !ready && sync.state === 'failed'
  const loading = !ready && !failed

  let list: ReactNode
  if (loading) {
    list = <NotificationListLoading />
  } else if (failed) {
    list = <ErrorState className={styles.state} title="Notifications could not be loaded" onRetry={sync.retry} />
  } else if (items.length === 0) {
    list = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={InboxCheckIcon} size={20} />}
        title="You're all caught up"
        description="Assignments, mentions, comments and changes on your issues and pull requests show up here."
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
      <>
        <NotificationList
          items={visible.slice(0, LISTED)}
          selectedId={selectedId}
          onOpen={open}
          onOpenIssue={openIssue}
          onSetUnread={setUnread}
          onDelete={remove}
        />
        {visible.length > LISTED && <p className={styles.more}>Only the {LISTED} newest are listed. Narrow the filters to see others.</p>}
      </>
    )
  }

  let preview: ReactNode
  if (selected?.type === 'agent') {
    preview = (
      <RunPreview
        key={selected.id}
        notification={selected}
        onBack={() => moveTo()}
        onMarkUnread={() => setUnread(selected.id, true)}
        onDelete={() => remove(selected.id)}
      />
    )
  } else if (selected?.type === 'release') {
    preview = (
      <ReleasePreview
        key={selected.id}
        notification={selected}
        onBack={() => moveTo()}
        onMarkUnread={() => setUnread(selected.id, true)}
        onDelete={() => remove(selected.id)}
      />
    )
  } else if (selected) {
    const actions = {
      onBack: () => moveTo(),
      onMarkUnread: () => setUnread(selected.id, true),
      onDelete: () => remove(selected.id),
    }
    preview = (
      <Suspense
        fallback={
          <div className={styles.previewEmpty} aria-busy="true">
            <p className={styles.previewEmptyText}>Loading…</p>
          </div>
        }
      >
        {selected.type === 'pull_request' ? (
          <PullPreview key={selected.id} notification={selected} {...actions} />
        ) : (
          <IssuePreview key={selected.id} notification={selected} {...actions} />
        )}
      </Suspense>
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
          <p className={styles.previewEmptyText}>What changed, and what it is about, appear here.</p>
        )}
      </div>
    )
  }

  return (
    <ListPage
      title="Inbox"
      className={styles.page}
      data-selected={selected ? '' : undefined}
      actions={
        <>
          <Button
            size="sm"
            variant="secondary"
            className={styles.markAll}
            disabled={!ready || unreadCount === 0}
            onClick={markAllRead}
          >
            <Icon icon={MailOpen01Icon} size={16} />
            Mark all read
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
            <ActionSeparator />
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
        </>
      }
      toolbar={
        <div className={listToolbar}>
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
              options={NOTIFICATION_TYPES.map((type) => ({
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
      }
    >
      {ready && sync.error && (
        <InlineError className={styles.alert} onRetry={sync.retry}>
          Your inbox could not be refreshed.
        </InlineError>
      )}

      <div className={styles.split} style={{ '--list-width': `${listPanel.width}px` } as CSSProperties}>
        <section className={styles.listColumn} aria-label="Notifications">
          <div key={show} ref={listFrame} className={styles.listFrame}>{list}</div>
          <div
            {...listPanel.handleProps}
            aria-label="Resize notification list"
            className={styles.resize}
            data-dragging={listPanel.dragging || undefined}
          />
        </section>
        <section ref={previewFrame} className={styles.previewFrame} aria-label="Notification preview">
          {preview}
        </section>
      </div>

      <CreateIssueDialog open={creating} onOpenChange={setCreating} />

      <ConfirmDialog
        open={confirmingDeleteAll}
        onClose={() => setConfirmingDeleteAll(false)}
        title="Delete all notifications?"
        description="This removes every notification in your inbox, read or not. What they are about is not changed."
        confirmLabel="Delete all"
        onConfirm={deleteAll}
      />
    </ListPage>
  )
}
