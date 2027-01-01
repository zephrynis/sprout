import { ArrowDown01Icon, ArrowLeft01Icon, ArrowUp01Icon, Copy01Icon, Delete02Icon, Link01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { type ComponentProps, type MouseEvent, useEffect, useState } from 'react'
import { EditableMarkdown } from '@/components/markdown/editable-markdown'
import {
  CrumbSeparator,
  CurrentCrumb,
  DetailHeader,
  DetailLayout,
  DetailLoading,
  DetailPage,
  DetailSection,
  HeaderMenuButton,
  Placeholder,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { PublicBadge } from '@/components/projects/public-badge'
import { TeamIcon } from '@/components/teams/team-icon'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { Button } from '@/components/ui/button/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EditableText } from '@/components/ui/editable-text'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { KeyHint } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useIsPublic } from '@/hooks/use-is-public'
import type { IssuePatch } from '@/lib/api/client'
import { issueQuery } from '@/lib/api/queries'
import { hasDraft } from '@/lib/has-draft'
import { SHORTCUTS, type ShortcutId, useShortcut } from '@/lib/shortcuts'
import { useAddComment, useDeleteIssue, useIssue, useIssueDetail, usePeopleOf, useStatuses, useTeams } from '@/lib/sync'
import { showNote } from '@/lib/toasts'
import type { Issue } from '@/lib/types'
import { useChangeIssues } from './change-issues'
import { CommentComposer } from './comment-composer'
import { IssueActivity } from './issue-activity'
import styles from './issue-page.module.css'
import { IssueProperties } from './issue-properties'
import { followTrail, stepWith } from './issue-trail'
import { newIssues, useIsBeingCreated } from './new-issues'
import { type Opened, type ShownIssue, isIssueId, showIssue } from './opened-issue'
import { SubIssues } from './sub-issues'
import { copyIssueKeys, copyIssueLinks, useIssueShortcuts } from './use-issue-shortcuts'

function HeaderButton({ id, label = SHORTCUTS[id].label, icon, ...props }: { id: ShortcutId; label?: string; icon: typeof Copy01Icon } & ComponentProps<typeof Button>) {
  return (
    <Tooltip content={<KeyHint id={id}>{label}</KeyHint>}>
      <Button {...props} variant="ghost" size="sm" iconOnly aria-label={label}>
        <Icon icon={icon} size={16} />
      </Button>
    </Tooltip>
  )
}

/** Stands in for the text of an issue whose properties are there already. */
function LoadingText({ label, widths }: { label: string; widths: string[] }) {
  return (
    <div className={styles.loadingText} aria-busy="true" aria-label={label}>
      {widths.map((width) => (
        <Placeholder key={width} width={width} />
      ))}
    </div>
  )
}

function LoadedIssue({
  shown: { issue, isRead, isNew },
  error,
  onRetry,
}: {
  shown: ShownIssue
  /** Why its description and timeline are not there. */
  error: Error | null
  onRetry: () => void
}) {
  const { change: changeIssues, save } = useChangeIssues()
  const addComment = useAddComment(issue.id)
  // Who can be mentioned. It would not reach anyone else.
  const members = usePeopleOf([issue.teamId])
  const statuses = useStatuses()
  const isPublic = useIsPublic()(issue.project)

  function change(patch: IssuePatch) {
    const [field] = Object.keys(patch)
    changeIssues([{ issue, patch }], `${field === 'statusId' ? 'status' : field} of ${issue.key}`)
  }

  useIssueShortcuts(
    () => [issue],
    (field) => {
      const button = document.querySelector(`[data-field="${field}"] button`)
      button?.scrollIntoView({ block: 'nearest' })
      return button
    },
  )
  const comments = issue.activity.filter((event) => event.body).length

  return (
    <DetailLayout
      label="Issue"
      head={
        <>
          <EditableText value={issue.title} onCommit={(title) => save({ issue, patch: { title } }, `title of ${issue.key}`)} label="Title" required className={detailTitle} />
          {isRead ? (
            <EditableMarkdown
              about={issue.id}
              value={issue.description}
              onSave={(description, descriptionBefore) => save({ issue: { ...issue, description: descriptionBefore }, patch: { description, descriptionBefore } }, `description of ${issue.key}`)}
              maxLength={50_000}
              members={members}
              issueId={issue.id}
            />
          ) : (
            !error && <LoadingText label="Loading description" widths={['92%', '78%']} />
          )}
          {/* There is only one level. */}
          {!issue.parent && <SubIssues issue={issue} />}
        </>
      }
      side={<IssueProperties issue={issue} isNew={isNew} listClassName={styles.properties} onChange={change} />}
    >
      <DetailSection id="issue-activity" title="Activity" note={comments > 0 && `${comments} ${comments === 1 ? 'comment' : 'comments'}`}>
        {isRead ? (
          <IssueActivity
            statuses={statuses}
            events={issue.activity}
            isPublic={isPublic}
            members={members}
            issueId={issue.id}
            onReply={(parentId, body, files) => addComment.mutateAsync({ body, files, parentId })}
          />
        ) : error ? (
          <ErrorState title="Description and activity could not be loaded" onRetry={onRetry} />
        ) : (
          <LoadingText label="Loading activity" widths={['46%']} />
        )}
        <div className={styles.newComment}>
          <CommentComposer about={issue.id} issueId={issue.id} isPublic={isPublic} members={members} onSubmit={(body, files) => addComment.mutateAsync({ body, files })} />
        </div>
      </DetailSection>
    </DetailLayout>
  )
}

/** An issue's page: title, description and activity beside its properties. Draw another one for each issue. */
export function IssuePage({ address, id = address }: Pick<Opened, 'address' | 'id'>) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const deleteIssue = useDeleteIssue(id)
  const { rememberFinal } = useChangeIssues()
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  // While this is under way the issue is already gone from the copy.
  const [deleting, setDeleting] = useState(false)
  const detail = useIssueDetail(id)
  const isNew = useIsBeingCreated(id)
  const [before, setBefore] = useState<ShownIssue | null>(null)
  const shown = showIssue(before, detail, { isNew, isDeleting: deleting })
  if (shown !== before) setBefore(shown)
  const current = shown?.issue
  const missing = !shown && detail.issue === null
  const name = current?.key ?? (isIssueId(address) ? '' : address)
  const team = useTeams()?.find((candidate) => candidate.id === current?.teamId)
  const isPublic = useIsPublic()
  const opened = deleting ? undefined : current

  const trail = followTrail(id, router.history.location.state.__TSR_index)
  const previous = useIssue(trail?.previous ?? '')
  const next = useIssue(trail?.next ?? '')

  const { isRead } = detail
  useEffect(() => {
    if (!isRead) return
    for (const one of [next, previous]) if (one && !newIssues.isBeingCreated(one.id)) void queryClient.prefetchQuery(issueQuery(one.key))
  }, [isRead, next, previous, queryClient])

  /** Says why the page stays, where leaving it would lose what was written. */
  function isHeld() {
    if (!hasDraft()) return false
    showNote('What you wrote is not saved yet. Submit or discard it first.')
    return true
  }

  function step(to: Issue | null | undefined, button?: 'previous' | 'next') {
    if (!to) return false
    if (isHeld()) return
    stepWith(button)
    // A reset would scroll it as far down as this one is.
    void navigate({ to: '/issues/$issueKey', params: { issueKey: newIssues.addressOf(to) }, replace: true, resetScroll: false })
  }

  /** A click that a key makes counts no presses. */
  const byKey = (event: MouseEvent) => event.detail === 0

  /** To wherever it was opened from, such as the inbox, which is then as it was left. */
  function leave() {
    if (isHeld()) return
    if (router.history.location.state.__TSR_index > 0) router.history.back()
    else void navigate({ to: '/issues' })
  }

  // Arrow keys are for reading on here.
  const isArrow = (event?: KeyboardEvent) => event?.key.startsWith('Arrow')
  useShortcut('previous', (event) => !isArrow(event) && step(previous))
  useShortcut('next', (event) => !isArrow(event) && step(next))
  useShortcut('back', leave)

  function confirmDelete() {
    setDeleting(true)
    deleteIssue.mutate(undefined, {
      onSuccess: () => {
        rememberFinal(`${name} was deleted, which cannot be undone.`)
        setConfirmingDelete(false)
        void navigate({ to: '/issues' })
      },
      onError: () => setDeleting(false),
    })
  }

  let body
  if (shown) {
    body = <LoadedIssue shown={shown} error={detail.error} onRetry={detail.retry} />
  } else if (detail.issue === undefined && !detail.error) {
    body = <DetailLoading label="Loading issue" />
  } else {
    body = missing ? (
      <EmptyState
        className={detailState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="Issue not found"
        description={`There is no issue ${name ? `called ${name}` : 'at this address'}. It may have been deleted, or the link may be wrong.`}
        action={
          <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/issues' })}>
            Back to issues
          </Button>
        }
      />
    ) : (
      <ErrorState className={detailState} title="This issue could not be loaded" onRetry={detail.retry} />
    )
  }

  return (
    <DetailPage title={missing ? 'Issue not found' : current ? `${name} ${current.title}` : name}>
      <DetailHeader
        crumbs={
          <>
            <HeaderButton id="back" label="Back" icon={ArrowLeft01Icon} onClick={leave} />
            {team && (
              <>
                <Link to="/teams/$teamKey/issues" params={{ teamKey: team.key }} className={styles.crumbTeam}>
                  <TeamIcon team={team} />
                  <span className={styles.crumbTeamName}>{team.name}</span>
                </Link>
                <CrumbSeparator className={styles.crumbTeamSeparator} />
              </>
            )}
            <CurrentCrumb>{name}</CurrentCrumb>
            {opened && !isNew && (
              <span className={styles.copy}>
                <HeaderButton id="copyKey" icon={Copy01Icon} onClick={() => void copyIssueKeys([opened])} />
              </span>
            )}
          </>
        }
      >
        {isPublic(current?.project) && <PublicBadge />}
        {trail && (
          <div className={styles.steps}>
            <span className={styles.position}>
              {trail.position} / {trail.total}
            </span>
            <HeaderButton id="previous" label="Previous issue" icon={ArrowUp01Icon} autoFocus={trail.button === 'previous'} aria-disabled={!previous} onClick={(event) => step(previous, byKey(event) ? 'previous' : undefined)} />
            <HeaderButton id="next" label="Next issue" icon={ArrowDown01Icon} autoFocus={trail.button === 'next'} aria-disabled={!next} onClick={(event) => step(next, byKey(event) ? 'next' : undefined)} />
          </div>
        )}
        {opened && (
          <>
            {!isNew && (
              <span className={styles.copy}>
                <HeaderButton id="copyLink" icon={Link01Icon} onClick={() => void copyIssueLinks([opened])} />
              </span>
            )}
            <ActionMenu label="Issue actions" trigger={<HeaderMenuButton label="Issue actions" />}>
              <ActionItem icon={<Icon icon={Delete02Icon} size={16} />} onSelect={() => setConfirmingDelete(true)} danger>
                Delete issue
              </ActionItem>
            </ActionMenu>
          </>
        )}
      </DetailHeader>

      {body}

      <ConfirmDialog
        open={confirmingDelete}
        onClose={() => {
          setConfirmingDelete(false)
          deleteIssue.reset()
        }}
        title={`Delete ${name}?`}
        description={`This permanently deletes the issue with its comments and activity. It cannot be undone.${
          current?.subIssueCount ? ' Its sub-issues are kept, without a parent.' : ''
        }`}
        error={deleteIssue.isError && 'The issue could not be deleted. Try again.'}
        confirmLabel="Delete issue"
        isPending={deleteIssue.isPending}
        onConfirm={confirmDelete}
      />
    </DetailPage>
  )
}
