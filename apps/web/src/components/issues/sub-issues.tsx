import { Link01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PickDialog } from '@/components/pull-requests/pick-dialog'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { Progress } from '@/components/ui/progress/progress'
import { issuesQuery, useUpdateListedIssue } from '@/lib/api/queries'
import type { Issue } from '@/lib/types'
import { CreateIssueDialog } from './create-issue-dialog'
import { ISSUE_STATUS_LABEL, StatusGlyph } from './issue-meta'
import { UnassignedMark } from './issue-pickers'
import styles from './sub-issues.module.css'

/** Finds an issue that can still become a sub-issue, and makes it one of `parent`. */
function AttachDialog({ parent, onClose }: { parent: Issue; onClose: () => void }) {
  const all = useQuery(issuesQuery())
  const attach = useUpdateListedIssue()

  let error: string | null = null
  if (all.isError) error = 'The issues could not be loaded. Try again.'
  else if (attach.isError) error = 'It could not be attached. One of the two may have changed in the meantime.'

  return (
    <PickDialog
      open
      onClose={onClose}
      title="Attach an existing issue"
      description={`It becomes a sub-issue of ${parent.key}. Issues that have a parent or sub-issues already are not listed.`}
      placeholder="Search issues"
      items={
        all.isError
          ? []
          : all.data
              ?.filter((issue) => !issue.parent && issue.subIssueCount === 0 && issue.key !== parent.key)
              .map((issue) => ({
                id: issue.key,
                name: issue.key,
                title: issue.title,
                icon: <StatusGlyph status={issue.status} />,
              }))
      }
      error={error}
      onPick={(key) => {
        if (attach.isPending) return
        const { title, status } = parent
        attach.mutate({ key, patch: { parent: { key: parent.key, title, status } } }, { onSuccess: onClose })
      }}
    />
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
            <li key={child.key}>
              <Link to="/issues/$issueKey" params={{ issueKey: child.key }} className={styles.row}>
                <span className={styles.status} title={ISSUE_STATUS_LABEL[child.status]}>
                  <StatusGlyph status={child.status} />
                  <span className={styles.srOnly}>{ISSUE_STATUS_LABEL[child.status]}</span>
                </span>
                <span className={styles.key}>{child.key}</span>
                <span className={styles.title}>{child.title}</span>
                <span className={styles.assignee} title={child.assignee?.name ?? 'Unassigned'}>
                  {child.assignee ? <Avatar name={child.assignee.name} size="sm" className={styles.avatar} /> : <UnassignedMark />}
                  <span className={styles.srOnly}>{child.assignee ? `Assigned to ${child.assignee.name}` : 'Unassigned'}</span>
                </span>
              </Link>
            </li>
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
