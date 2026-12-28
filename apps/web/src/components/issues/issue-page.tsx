import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  Delete02Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { EditableMarkdown } from '@/components/markdown/editable-markdown'
import { PublicBadge } from '@/components/projects/public-badge'
import { TeamMark } from '@/components/teams/team-mark'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import menuStyles from '@/components/ui/dropdown-menu/dropdown-menu.module.css'
import { EditableText } from '@/components/ui/editable-text'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import optionStyles from '@/components/ui/option-menu.module.css'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { ApiError, NotFoundError, type IssuePatch } from '@/lib/api/client'
import { issueQuery, teamsQuery, useAddComment, useDeleteIssue, usePublicProjectIds, useUpdateIssue } from '@/lib/api/queries'
import type { Issue, Named } from '@/lib/types'
import { CommentComposer } from './comment-composer'
import { IssueActivity } from './issue-activity'
import { LoadingIssue } from './issue-loading'
import styles from './issue-page.module.css'
import { IssueProperties } from './issue-properties'
import { MoveToPublicDialog } from './move-to-public-dialog'
import { SubIssues } from './sub-issues'

function LoadedIssue({ issue }: { issue: Issue }) {
  const updateIssue = useUpdateIssue(issue.key)
  const addComment = useAddComment(issue.key)
  const publicProjects = usePublicProjectIds()
  const isPublic = issue.project !== null && publicProjects.has(issue.project.id)
  const [movingTo, setMovingTo] = useState<Named | null>(null)
  // The project may have become public after this page loaded, in which case the server asks.
  const isUnconfirmed = updateIssue.error instanceof ApiError && updateIssue.error.code === 'confirm_public'
  const publicTarget = movingTo ?? (isUnconfirmed ? updateIssue.variables?.project : null) ?? null

  function change(patch: IssuePatch) {
    if (patch.project && publicProjects.has(patch.project.id)) setMovingTo(patch.project)
    else updateIssue.mutate(patch)
  }
  const comments = issue.activity.filter((event) => event.body).length

  return (
    <div className={styles.scroll}>
      {((updateIssue.isError && !isUnconfirmed) || addComment.isError) && (
        <p role="alert" className={styles.alert}>
          <Icon icon={AlertCircleIcon} size={16} />
          Your last change could not be saved. Check your connection and try again.
        </p>
      )}
      <div className={styles.layout}>
        <section className={styles.head} aria-label="Issue">
          <EditableText
            value={issue.title}
            onCommit={(title) => change({ title })}
            label="Title"
            required
            className={styles.title}
          />
          <EditableMarkdown value={issue.description} onSave={(description) => updateIssue.mutateAsync({ description })} maxLength={20_000} />
          {/* There is only one level. */}
          {!issue.parent && <SubIssues issue={issue} />}
        </section>

        <aside className={styles.side} aria-label="Issue properties">
          <div className={styles.sideInner}>
            <IssueProperties issue={issue} listClassName={styles.properties} onChange={change} />
          </div>
        </aside>

        <section className={styles.activity} aria-labelledby="issue-activity">
          <div className={styles.activityHead}>
            <h2 id="issue-activity" className={styles.sectionTitle}>
              Activity
            </h2>
            {comments > 0 && (
              <span className={styles.sectionCount}>
                {comments} {comments === 1 ? 'comment' : 'comments'}
              </span>
            )}
          </div>
          <IssueActivity
            events={issue.activity}
            isPublic={isPublic}
            onReply={(parentId, body, attachments) => addComment.mutate({ body, attachments, parentId })}
          />
          <div className={styles.newComment}>
            <CommentComposer isPublic={isPublic} onSubmit={(body, attachments) => addComment.mutate({ body, attachments })} />
          </div>
        </section>
      </div>

      <MoveToPublicDialog
        issueKey={issue.key}
        project={publicTarget}
        onCancel={() => {
          setMovingTo(null)
          if (isUnconfirmed) updateIssue.reset()
        }}
        onConfirm={(project) => {
          setMovingTo(null)
          updateIssue.mutate({ project, confirmPublic: true })
        }}
      />
    </div>
  )
}

/** An issue's page: title, description and activity beside its properties. */
export function IssuePage({ issueKey, onOpenNavigation }: { issueKey: string; onOpenNavigation: () => void }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const deleteIssue = useDeleteIssue(issueKey)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  // While a delete is in flight (and once it has succeeded) this page must not fetch the issue again: the delete
  // removes the cached issue, and a mounted query would refetch it straight away and get a 404.
  const [deleting, setDeleting] = useState(false)
  const issue = useQuery({ ...issueQuery(issueKey), enabled: !deleting })
  // The page keeps showing the issue it had until it navigates away.
  const shown = useRef<Issue | undefined>(undefined)
  if (issue.data) shown.current = issue.data
  const current = issue.data ?? (deleting ? shown.current : undefined)
  const teamId = current?.teamId
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === teamId)
  const publicProjects = usePublicProjectIds()

  function confirmDelete() {
    setDeleting(true)
    // Stop any fetch of this issue that is already running, so it cannot land after the delete.
    void queryClient.cancelQueries({ queryKey: issueQuery(issueKey).queryKey })
    deleteIssue.mutate(undefined, {
      onSuccess: () => {
        setConfirmingDelete(false)
        void navigate({ to: '/issues' })
      },
      onError: () => setDeleting(false),
    })
  }

  let body
  if (deleting && shown.current) {
    body = <LoadedIssue key={shown.current.key} issue={shown.current} />
  } else if (issue.isPending) {
    body = <LoadingIssue />
  } else if (issue.isError) {
    const missing = issue.error instanceof NotFoundError
    body = (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={missing ? Search01Icon : AlertCircleIcon} size={20} />}
        title={missing ? 'Issue not found' : 'This issue could not be loaded'}
        description={
          missing
            ? `There is no issue called ${issueKey}. It may have been deleted, or the link may be wrong.`
            : 'Check your connection, then try again.'
        }
        action={
          missing ? (
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/issues' })}>
              Back to issues
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => void issue.refetch()}>
              Try again
            </Button>
          )
        }
      />
    )
  } else {
    // Keyed so a half-typed edit never carries over to another issue.
    body = <LoadedIssue key={issue.data.key} issue={issue.data} />
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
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
        <nav aria-label="Breadcrumb" className={styles.crumbs}>
          <Link to="/issues" className={styles.back}>
            <Icon icon={ArrowLeft01Icon} size={16} />
            <span>Issues</span>
          </Link>
          <span className={styles.crumbSep} aria-hidden="true">
            /
          </span>
          {team && (
            <>
              <span className={styles.crumbTeam}>
                <TeamMark team={team} />
                <span className={styles.crumbTeamName}>{team.name}</span>
              </span>
              <span className={`${styles.crumbSep} ${styles.crumbTeamSep}`} aria-hidden="true">
                /
              </span>
            </>
          )}
          <span className={styles.crumbKey} aria-current="page">
            {issueKey}
          </span>
        </nav>
        {current?.project && publicProjects.has(current.project.id) && <PublicBadge />}
        {issue.isSuccess && !deleting && (
          <Menu.Root>
            <Tooltip content="Issue actions">
              <Menu.Trigger asChild>
                <button type="button" className={styles.iconButton} aria-label="Issue actions">
                  <Icon icon={MoreHorizontalIcon} size={18} />
                </button>
              </Menu.Trigger>
            </Tooltip>
            <Menu.Portal>
              <Menu.Content
                className={`${menuStyles.menu} ${optionStyles.menu}`}
                align="end"
                sideOffset={6}
                collisionPadding={12}
              >
                <Menu.Item
                  className={`${menuStyles.item} ${optionStyles.item} ${styles.dangerItem}`}
                  onSelect={() => setConfirmingDelete(true)}
                >
                  <span className={`${menuStyles.icon} ${optionStyles.icon}`} aria-hidden="true">
                    <Icon icon={Delete02Icon} size={16} />
                  </span>
                  <span className={optionStyles.label}>Delete issue</span>
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        )}
      </header>

      {body}

      <Dialog
        open={confirmingDelete}
        onOpenChange={(open) => {
          setConfirmingDelete(open)
          if (!open) deleteIssue.reset()
        }}
      >
        <DialogContent
          title={`Delete ${issueKey}?`}
          description={`This permanently deletes the issue with its comments and activity. It cannot be undone.${
            issue.data?.subIssueCount ? ' Its sub-issues are kept, without a parent.' : ''
          }`}
          className={styles.confirm}
        >
          {deleteIssue.isError && (
            <p role="alert" className={styles.confirmError}>
              The issue could not be deleted. Try again.
            </p>
          )}
          <div className={styles.confirmActions}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={deleteIssue.isPending}
              onClick={confirmDelete}
            >
              Delete issue
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
