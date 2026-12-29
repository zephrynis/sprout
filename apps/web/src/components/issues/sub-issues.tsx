import { Link01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PickDialog } from '@/components/pull-requests/pick-dialog'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { Progress } from '@/components/ui/progress/progress'
import { useIssues, useUpdateListedIssue } from '@/lib/sync'
import type { Issue, SubIssue } from '@/lib/types'
import { useChangeIssues } from './change-issues'
import { CreateIssueDialog } from './create-issue-dialog'
import { StatusGlyph } from './issue-meta'
import { UnassignedMark } from './issue-pickers'
import { useIssueAddress } from './new-issues'
import styles from './sub-issues.module.css'

/**
 * Finds an issue that can still become a sub-issue, and makes it one of `parent`. Offers those there were when it
 * was opened, so that nothing moves once one is picked.
 */
function AttachDialog({ parent, onClose }: { parent: Issue; onClose: () => void }) {
  const issues = useIssues() ?? []
  const [candidates] = useState(() => issues.filter((issue) => !issue.parent && issue.subIssueCount === 0 && issue.id !== parent.id))
  const attach = useUpdateListedIssue({ isSilent: true })
  const { remember } = useChangeIssues()

  return (
    <PickDialog
      open
      onClose={onClose}
      title="Attach an existing issue"
      description={`It becomes a sub-issue of ${parent.key}. Issues that have a parent or sub-issues already are not listed.`}
      placeholder="Search issues"
      items={candidates.map(({ id, key, title, status }) => ({ id, name: key, title, icon: <StatusGlyph status={status} /> }))}
      error={attach.isError ? 'It could not be attached. One of the two may have changed in the meantime.' : null}
      onPick={(id) => {
        if (attach.isPending) return
        const issue = candidates.find((candidate) => candidate.id === id)!
        const { key, title, status } = parent
        const patch = { parent: { id: parent.id, key, title, status } }
        const forget = remember([{ issue, patch }], `parent of ${issue.key}`)
        attach.mutateAsync({ id, patch }, { onSuccess: onClose }).catch(() => forget(id))
      }}
    />
  )
}

function SubIssueRow({ issue }: { issue: SubIssue }) {
  return (
    <li>
      <Link to="/issues/$issueKey" params={{ issueKey: useIssueAddress(issue) }} className={styles.row}>
        <span className={styles.status} title={issue.statusName}>
          <StatusGlyph status={issue.status} />
          <span className={styles.srOnly}>{issue.statusName}</span>
        </span>
        <span className={styles.key}>{issue.key}</span>
        <span className={styles.title}>{issue.title}</span>
        <span className={styles.assignee} title={issue.assignee?.name ?? 'Unassigned'}>
          {issue.assignee ? <Avatar name={issue.assignee.name} size="sm" className={styles.avatar} /> : <UnassignedMark />}
          <span className={styles.srOnly}>{issue.assignee ? `Assigned to ${issue.assignee.name}` : 'Unassigned'}</span>
        </span>
      </Link>
    </li>
  )
}

/** The sub-issues of an issue with their progress, and ways to add one. */
export function SubIssues({ issue }: { issue: Issue }) {
  const [dialog, setDialog] = useState<'create' | 'attach' | null>(null)
  const { subIssues, subIssueCount: total, subIssueDoneCount: done } = issue
  const progress = `${done} of ${total} done`

  return (
    <section className={styles.section} aria-labelledby="sub-issues">
      <div className={styles.head}>
        <h2 id="sub-issues" className={styles.heading}>
          Sub-issues
        </h2>
        {total > 0 && (
          <>
            <span className={styles.count}>{progress}</span>
            <Progress
              value={done}
              max={total}
              aria-label="Sub-issues done"
              aria-valuetext={progress}
              className={styles.bar}
            />
          </>
        )}
      </div>
      {total > 0 && (
        <ul className={styles.list}>
          {subIssues.map((child) => (
            <SubIssueRow key={child.id ?? child.key} issue={child} />
          ))}
        </ul>
      )}
      <div className={styles.buttons}>
        <button type="button" className={styles.textButton} onClick={() => setDialog('create')}>
          <Icon icon={PlusSignIcon} size={14} />
          Add sub-issue
        </button>
        <button type="button" className={styles.textButton} onClick={() => setDialog('attach')}>
          <Icon icon={Link01Icon} size={14} />
          Attach existing
        </button>
      </div>
      <CreateIssueDialog open={dialog === 'create'} onOpenChange={(open) => setDialog(open ? 'create' : null)} parent={issue} />
      {/* Mounted only while open, so every opening starts with an empty search. */}
      {dialog === 'attach' && <AttachDialog parent={issue} onClose={() => setDialog(null)} />}
    </section>
  )
}
