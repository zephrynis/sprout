import {
  AlertCircleIcon,
  Cancel01Icon,
  Delete02Icon,
  InboxCheckIcon,
  InboxIcon,
  MailOpen01Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Suspense, lazy, useMemo, useState, type CSSProperties, type ReactNode } from 'react'

import { CreateIssueDialog } from '@/components/issues/create-issue-dialog'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { FilterButton } from '@/components/ui/filter-button'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useResizableWidth } from '@/hooks/use-resizable-width'
import {
  issueQuery,
  notificationsQuery,
  useDeleteNotification,
  useDeleteNotifications,
  useMarkAllNotificationsRead,
  useSetNotificationRead,
} from '@/lib/api/queries'
import type { Issue } from '@/lib/types'
import { ActionItem, ActionMenu, ActionSeparator } from './action-menu'
import styles from './inbox-page.module.css'
import { IssuePreview } from './issue-preview'
import { NotificationList, NotificationListLoading } from './notification-list'
import { NOTIFICATION_TYPES, describePullEvent, describeRun, describeRunEnd, findComment, runTitle, verbFor, type InboxItem } from './notifications'
import { RunPreview } from './run-preview'

// It brings what is needed to show Markdown, which is a third of this page and often not needed at all.
const PullPreview = lazy(() => import('./pull-preview').then((module) => ({ default: module.PullPreview })))

type Show = 'all' | 'unread'

/** Phones open an issue straight away; wider screens preview it first. */
const PHONE_QUERY = '(max-width: 767px)'
const isPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches

/** Issues fetched to show comment text in the list; the rest show it once opened. */
const EXCERPT_FETCH_LIMIT = 24

/** The inbox: notifications on the left, the selected one previewed on the right. */
export function InboxPage({ onOpenNavigation }: { onOpenNavigation: () => void }) {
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
    storageKey: 'sprout.inbox.width',
    defaultWidth: 480,
    min: 340,
    max: 720,
  })

  const all = useMemo(() => notifications.data ?? [], [notifications.data])
  const issueNotifications = useMemo(() => all.filter((item) => item.type !== 'pull_request' && item.type !== 'agent'), [all])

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
  const items: InboxItem[] = all.map((notification) => {
    const common = { id: notification.id, type: notification.type, time: notification.time, unread: !notification.read }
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
    return {
      ...common,
      actor: notification.actor,
      verb: verbFor(notification),
      ref: notification.issue.key,
      title: notification.issue.title,
      status: notification.issue.status,
      excerpt:
        notification.type === 'comment'
          ? findComment(issuesByKey.get(notification.issue.key), notification)?.body
          : undefined,
    }
  })

  const selected = all.find((item) => item.id === selectedId)

  function setUnread(id: string, unread: boolean) {
    setRead.mutate({ id, read: !unread })
  }

  function remove(id: string) {
    deleteNotification.mutate(id)
    if (id === selectedId) setSelectedId(null)
  }

  function openIssue(item: InboxItem) {
    if (item.unread) setUnread(item.id, false)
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
    list = <NotificationListLoading />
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
        description="Assignments, comments and changes on your issues and pull requests show up here."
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
      <NotificationList
        items={visible}
        selectedId={selectedId}
        onOpen={open}
        onOpenIssue={openIssue}
        onSetUnread={setUnread}
        onDelete={remove}
      />
    )
  }

  let preview: ReactNode
  if (selected?.type === 'agent') {
    preview = (
      <RunPreview
        key={selected.id}
        notification={selected}
        onBack={() => setSelectedId(null)}
        onMarkUnread={() => setUnread(selected.id, true)}
        onDelete={() => remove(selected.id)}
      />
    )
  } else if (selected?.type === 'pull_request') {
    preview = (
      <Suspense
        fallback={
          <div className={styles.previewEmpty} aria-busy="true">
            <p className={styles.previewEmptyText}>Loading…</p>
          </div>
        }
      >
        <PullPreview
          key={selected.id}
          notification={selected}
          onBack={() => setSelectedId(null)}
          onMarkUnread={() => setUnread(selected.id, true)}
          onDelete={() => remove(selected.id)}
        />
      </Suspense>
    )
  } else if (selected) {
    preview = (
      <IssuePreview
        key={selected.id}
        notification={selected}
        onBack={() => setSelectedId(null)}
        onMarkUnread={() => setUnread(selected.id, true)}
        onDelete={() => remove(selected.id)}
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
          <p className={styles.previewEmptyText}>What changed, and what it is about, appear here.</p>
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

      <CreateIssueDialog open={creating} onOpenChange={setCreating} />

      <Dialog open={confirmingDeleteAll} onOpenChange={setConfirmingDeleteAll}>
        <DialogContent
          title="Delete all notifications?"
          description="This removes every notification in your inbox, read or not. What they are about is not changed."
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
