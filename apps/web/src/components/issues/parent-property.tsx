import { Cancel01Icon, Edit02Icon, HierarchyIcon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PickDialog } from '@/components/pull-requests/pick-dialog'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { Icon } from '@/components/ui/lib/icons'
import { Property } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import { useIssues, useUpdateIssue } from '@/lib/sync'
import type { Issue, IssueRef } from '@/lib/types'
import { useChangeIssues } from './change-issues'
import { StatusGlyph } from './issue-meta'
import { useIssueAddress } from './new-issues'
import styles from './sub-issues.module.css'

function ParentLink({ parent }: { parent: IssueRef }) {
  return (
    <Link
      to="/issues/$issueKey"
      params={{ issueKey: useIssueAddress(parent) }}
      className={`${propertyStyles.button} ${styles.parentLink}`}
      title={`${parent.key}: ${parent.title}`}
    >
      <StatusGlyph status={parent.status} />
      <span className={styles.key}>{parent.key}</span>
      <span className={propertyStyles.text}>{parent.title}</span>
    </Link>
  )
}

/** Finds an issue that can be the parent of `issue`. Offers those there were when it was opened, so that nothing moves once one is picked. */
function ParentDialog({ issue, error, onPick, onClose }: { issue: Issue; error: string | null; onPick: (parent: Issue) => void; onClose: () => void }) {
  const issues = useIssues() ?? []
  const [{ parent }] = useState(issue)
  const [candidates] = useState(() => issues.filter((other) => !other.parent && other.id !== issue.id && other.id !== parent?.id))
  return (
    <PickDialog
      open
      onClose={onClose}
      title={parent ? 'Change parent' : 'Choose a parent'}
      description={`${issue.key} becomes a sub-issue of it. Sub-issues are not listed, as they cannot have any themselves.`}
      placeholder="Search issues"
      items={candidates.map(({ id, key, title, status }) => ({ id, name: key, title, icon: <StatusGlyph status={status} /> }))}
      error={error}
      onPick={(id) => onPick(candidates.find((candidate) => candidate.id === id)!)}
    />
  )
}

/** The issue this one is part of: a link to it, and ways to choose another or none. */
export function ParentProperty({ issue }: { issue: Issue }) {
  const { parent } = issue
  const [choosing, setChoosing] = useState(false)
  const update = useUpdateIssue(issue.id, { isSilent: true })
  const { remember } = useChangeIssues()

  function change(next: IssueRef | null) {
    const forget = remember([{ issue, patch: { parent: next } }], `parent of ${issue.key}`)
    update.mutateAsync({ parent: next }, { onSuccess: close }).catch(() => forget(issue.id))
  }

  function close() {
    setChoosing(false)
    update.reset()
  }

  function choose({ id, key, title, status }: Issue) {
    if (!update.isPending) change({ id, key, title, status })
  }

  return (
    <Property label="Parent">
      {parent ? (
        <span className={styles.parent}>
          <ParentLink parent={parent} />
          <ActionMenu
            label="Change or remove the parent"
            trigger={
              <button type="button" className={styles.parentActions} aria-label="Change or remove the parent">
                <Icon icon={MoreHorizontalIcon} size={16} />
              </button>
            }
          >
            <ActionItem icon={<Icon icon={Edit02Icon} size={16} />} onSelect={() => setChoosing(true)}>
              Change parent
            </ActionItem>
            <ActionItem icon={<Icon icon={Cancel01Icon} size={16} />} onSelect={() => change(null)}>
              Remove parent
            </ActionItem>
          </ActionMenu>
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
        <ParentDialog
          issue={issue}
          error={update.isError ? `${issue.key} could not be moved there. One of the two may have changed in the meantime.` : null}
          onPick={choose}
          onClose={close}
        />
      )}
    </Property>
  )
}
