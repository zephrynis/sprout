import { ArrowUpRight01Icon, BotIcon, Delete02Icon, Mail01Icon, MailOpen01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import type { KeyboardEvent } from 'react'
import agentStyles from '@/components/agents/runs.module.css'
import { StatusGlyph } from '@/components/issues/issue-meta'
import { PullStateIcon } from '@/components/pull-requests/pull-meta'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { rowMotion } from '@/components/ui/row-motion'
import { ActionItem, ActionMenu } from './action-menu'
import styles from './notification-list.module.css'
import type { InboxItem } from './notifications'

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
        {item.runId ? (
          <span className={`${styles.rowAvatar} ${agentStyles.agentMark}`} aria-hidden="true">
            <Icon icon={BotIcon} size={16} />
          </span>
        ) : (
          <Avatar name={item.actor} size="sm" className={styles.rowAvatar} aria-hidden="true" />
        )}
        <span className={styles.rowBody}>
          <span className={styles.rowTop}>
            <span className={styles.rowEvent}>
              <span className={styles.rowActor}>{item.actor}</span> {item.verb}
            </span>
            <span className={styles.rowTime}>{item.time}</span>
          </span>
          <span className={styles.rowSubject}>
            {item.status && <StatusGlyph status={item.status} className={styles.rowGlyph} />}
            {item.pull && <PullStateIcon state={item.pull.state} className={styles.rowGlyph} />}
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
          {item.runId ? 'Open run' : item.pull ? 'Open pull request' : 'Open issue'}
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

export function NotificationListLoading() {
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

export function NotificationList({
  items,
  selectedId,
  onOpen,
  onOpenIssue,
  onSetUnread,
  onDelete,
}: {
  items: InboxItem[]
  selectedId: string | null
  onOpen: (item: InboxItem) => void
  onOpenIssue: (item: InboxItem) => void
  onSetUnread: (id: string, unread: boolean) => void
  onDelete: (id: string) => void
}) {
  return (
    <ul className={styles.rows} aria-label="Notifications" onKeyDown={onListKeyDown}>
      <AnimatePresence initial={false} mode="popLayout">
        {items.map((item) => (
          <Row
            key={item.id}
            item={item}
            selected={item.id === selectedId}
            onOpen={() => onOpen(item)}
            onSetUnread={(unread) => onSetUnread(item.id, unread)}
            onDelete={() => onDelete(item.id)}
            onOpenIssue={() => onOpenIssue(item)}
          />
        ))}
      </AnimatePresence>
    </ul>
  )
}
