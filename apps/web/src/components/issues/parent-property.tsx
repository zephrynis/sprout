import { Cancel01Icon, Edit02Icon, HierarchyIcon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PickDialog } from '@/components/pull-requests/pick-dialog'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { Icon } from '@/components/ui/lib/icons'
import optionStyles from '@/components/ui/option-menu.module.css'
import { Property } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import { issuesQuery, useUpdateIssue } from '@/lib/api/queries'
import type { Issue } from '@/lib/types'
import { StatusGlyph } from './issue-meta'
import styles from './sub-issues.module.css'

/** The issue this one is part of: a link to it, and ways to choose another or none. */
export function ParentProperty({ issue }: { issue: Issue }) {
  const { parent } = issue
  const [choosing, setChoosing] = useState(false)
  const update = useUpdateIssue(issue.key)
  const all = useQuery({ ...issuesQuery(), enabled: choosing })

  function close() {
    setChoosing(false)
    update.reset()
  }

  function choose(key: string) {
    const chosen = all.data?.find((candidate) => candidate.key === key)
    if (!chosen || update.isPending) return
    update.mutate({ parent: { key, title: chosen.title, status: chosen.status } }, { onSuccess: close })
  }

  let error: string | null = null
  if (all.isError) error = 'The issues could not be loaded. Try again.'
  else if (update.isError) error = `${issue.key} could not be moved there. One of the two may have changed in the meantime.`

  return (
    <Property label="Parent">
      {parent ? (
        <span className={styles.parent}>
          <Link
            to="/issues/$issueKey"
            params={{ issueKey: parent.key }}
            className={`${propertyStyles.button} ${styles.parentLink}`}
            title={`${parent.key}: ${parent.title}`}
          >
            <StatusGlyph status={parent.status} />
            <span className={styles.key}>{parent.key}</span>
            <span className={propertyStyles.text}>{parent.title}</span>
          </Link>
          <Menu.Root>
            <Menu.Trigger asChild>
              <button type="button" className={styles.parentActions} aria-label="Change or remove the parent">
                <Icon icon={MoreHorizontalIcon} size={16} />
              </button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                className={`${menuStyles.menu} ${optionStyles.menu}`}
                align="end"
                sideOffset={6}
                collisionPadding={12}
              >
                <Menu.Item className={`${menuStyles.item} ${optionStyles.item}`} onSelect={() => setChoosing(true)}>
                  <span className={`${menuStyles.icon} ${optionStyles.icon}`} aria-hidden="true">
                    <Icon icon={Edit02Icon} size={16} />
                  </span>
                  <span className={optionStyles.label}>Change parent</span>
                </Menu.Item>
                <Menu.Item
                  className={`${menuStyles.item} ${optionStyles.item}`}
                  onSelect={() => update.mutate({ parent: null })}
                >
                  <span className={`${menuStyles.icon} ${optionStyles.icon}`} aria-hidden="true">
                    <Icon icon={Cancel01Icon} size={16} />
                  </span>
                  <span className={optionStyles.label}>Remove parent</span>
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </span>
      ) : (
        <button type="button" className={propertyStyles.button} aria-label="Parent: none" onClick={() => setChoosing(true)}>
          <Icon icon={HierarchyIcon} size={16} className={propertyStyles.icon} />
          <span className={propertyStyles.text} data-muted="">
            No parent
          </span>
        </button>
      )}
      {!choosing && update.isError && (
        <span role="alert" className={styles.failed}>
          Not saved. Try again.
        </span>
      )}
      {/* Mounted only while open, so every opening starts with an empty search. */}
      {choosing && (
        <PickDialog
          open
          onClose={close}
          title={parent ? 'Change parent' : 'Choose a parent'}
          description={`${issue.key} becomes a sub-issue of it. Sub-issues are not listed, as they cannot have any themselves.`}
          placeholder="Search issues"
          items={
            all.isError
              ? []
              : all.data
                  ?.filter((other) => !other.parent && other.key !== issue.key && other.key !== parent?.key)
                  .map((other) => ({
                    id: other.key,
                    name: other.key,
                    title: other.title,
                    icon: <StatusGlyph status={other.status} />,
                  }))
          }
          error={error}
          onPick={choose}
        />
      )}
    </Property>
  )
}
