import * as Menu from '@radix-ui/react-dropdown-menu'
import type { ReactNode } from 'react'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import styles from './action-menu.module.css'

/** A menu of actions behind an icon button, which `label` names in a tooltip. */
export function ActionMenu({ label, children, trigger }: { label: string; children: ReactNode; trigger: ReactNode }) {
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

export function ActionItem({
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
      className={`${menuStyles.item} ${styles.item}`}
      data-danger={danger || undefined}
      onSelect={onSelect}
      disabled={disabled}
    >
      <span className={menuStyles.icon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.label}>{children}</span>
    </Menu.Item>
  )
}

export function ActionSeparator() {
  return <Menu.Separator className={menuStyles.separator} />
}
