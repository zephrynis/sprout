import { ArrowUpRight01Icon, BotIcon, Delete02Icon, Mail01Icon, MailOpen01Icon, MoreHorizontalIcon, PackageIcon } from '@hugeicons/core-free-icons'
import { memo, useEffect, useRef, type RefObject } from 'react'
import agentStyles from '@/components/agents/runs.module.css'
import { StatusGlyph } from '@/components/issues/issue-meta'
import { PullStateIcon } from '@/components/pull-requests/pull-meta'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { timeInWords } from '@/lib/api/client'
import styles from './notification-list.module.css'
import type { InboxItem } from './notifications'

interface Handlers {
  onOpen: (item: InboxItem) => void
  onOpenIssue: (item: InboxItem) => void
  onSetUnread: (id: string, unread: boolean) => void
  onDelete: (id: string) => void
}

/** The handlers come in a ref, so that moving to another row draws two rows and not the list. */
const Row = memo(function Row({ item, selected, handlers }: { item: InboxItem; selected: boolean; handlers: RefObject<Handlers> }) {
  return (
    <li className={styles.row} data-id={item.id} data-unread={item.unread || undefined} data-selected={selected || undefined}>
      <button
        type="button"
        className={styles.rowButton}
        aria-current={selected || undefined}
        aria-label={`${item.unread ? 'Unread: ' : ''}${item.actor} ${item.verb}, ${item.ref} ${item.title}, ${timeInWords(item.time)}`}
        onClick={() => handlers.current.onOpen(item)}
        onDoubleClick={() => handlers.current.onOpenIssue(item)}
        onKeyDown={(event) => {
          // The shortcut leaves Enter to the button with the focus, which has nothing left to open here.
          if (event.key !== 'Enter' || event.repeat || !selected) return
          event.preventDefault()
          handlers.current.onOpenIssue(item)
        }}
      >
        <span className={styles.unreadDot} aria-hidden="true" />
        {item.runId || item.releaseUrl ? (
          <span className={`${styles.rowAvatar} ${agentStyles.agentMark}`} aria-hidden="true">
            <Icon icon={item.runId ? BotIcon : PackageIcon} size={16} />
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
        <ActionItem icon={<Icon icon={ArrowUpRight01Icon} size={16} />} onSelect={() => handlers.current.onOpenIssue(item)}>
          {item.runId ? 'Open run' : item.releaseUrl ? 'Open release notes' : item.pull ? 'Open pull request' : 'Open issue'}
        </ActionItem>
        <ActionItem
          icon={<Icon icon={item.unread ? MailOpen01Icon : Mail01Icon} size={16} />}
          onSelect={() => handlers.current.onSetUnread(item.id, !item.unread)}
        >
          {item.unread ? 'Mark as read' : 'Mark as unread'}
        </ActionItem>
        <ActionItem icon={<Icon icon={Delete02Icon} size={16} />} onSelect={() => handlers.current.onDelete(item.id)} danger>
          Delete notification
        </ActionItem>
      </ActionMenu>
    </li>
  )
})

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

export function NotificationList({ items, selectedId, ...latest }: { items: InboxItem[]; selectedId: string | null } & Handlers) {
  const handlers = useRef<Handlers>(latest)
  useEffect(() => {
    handlers.current = latest
  })
  return (
    <ul className={styles.rows} aria-label="Notifications">
      {items.map((item) => (
        <Row key={item.id} item={item} selected={item.id === selectedId} handlers={handlers} />
      ))}
    </ul>
  )
}
