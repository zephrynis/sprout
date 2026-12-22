import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowTurnBackwardIcon,
  Attachment01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Comment01Icon,
  Delete02Icon,
  File01Icon,
  FlashIcon,
  Folder01Icon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignCircleIcon,
  Search01Icon,
  Tag01Icon,
  UserIcon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Avatar } from '@/components/arc-v2/avatar/avatar'
import { Button } from '@/components/arc-v2/button/button'
import { DatePicker } from '@/components/arc-v2/date-picker/date-picker'
import { Dialog, DialogContent } from '@/components/arc-v2/dialog/dialog'
import menuStyles from '@/components/arc-v2/dropdown-menu/dropdown-menu.module.css'
import { EmptyState } from '@/components/arc-v2/empty-state/empty-state'
import { Icon } from '@/components/arc-v2/lib/icons'
import { Tooltip } from '@/components/arc-v2/tooltip/tooltip'
import { NotFoundError, type IssuePatch, type Team } from '@/lib/api/client'
import {
  issueQuery,
  labelsQuery,
  membersQuery,
  projectsQuery,
  teamsQuery,
  useAddComment,
  useCreateLabel,
  useCreateProject,
  useDeleteIssue,
  useUpdateIssue,
} from '@/lib/api/queries'
import type {
  ActivityEvent,
  ActivityType,
  Attachment,
  Issue,
  IssueRef,
  IssueStatus,
  PullRequestRef,
  PullRequestState,
} from '@/lib/inbox-data'
import {
  ISSUE_STATUS_LABEL,
  PRIORITY_LABEL,
  PriorityGlyph,
  StatusGlyph,
  isOverdue,
} from './arc-issue-meta'
import {
  MenuCreateField,
  MultiMenu,
  NONE,
  PickMenu,
  UnassignedMark,
  peopleOptions,
  priorityOptions,
  statusOptions,
} from './arc-issue-menus'
import issueStyles from './arc-issues.module.css'
import styles from './arc-issue-detail.module.css'

/* ------------------------------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------------------------------- */

/** `YYYY-MM-DD` as a local date (not UTC midnight, which can show the day before). */
function fromISODate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}
function toISODate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const STATUS_BY_LABEL = Object.fromEntries(
  Object.entries(ISSUE_STATUS_LABEL).map(([status, label]) => [label.toLowerCase(), status as IssueStatus]),
)

/**
 * Fits a textarea's height to its text: when the text changes, and when its width changes (a resized window, a
 * rotated phone, the sidebar folding), since the same text then wraps onto a different number of lines.
 */
function fitHeight(element: HTMLTextAreaElement) {
  element.style.height = 'auto'
  // scrollHeight leaves out the borders, which a border-box height includes.
  element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
}

function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    if (ref.current) fitHeight(ref.current)
  }, [ref, text])

  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      fitHeight(element)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
}

/** Space kept between a floating calendar and the viewport's edges, and between it and its field. */
const VIEWPORT_MARGIN = 12
const POPOVER_GAP = 8
/** At and below this width the calendar is a bottom sheet (CSS), so it needs no placement. */
const SHEET_QUERY = '(max-width: 560px)'

/**
 * Keeps the date picker's calendar on screen. Arc's picker always drops the calendar below its field, which runs off
 * the bottom when the field sits low. When it opens, this measures it: below if it fits, else above if that fits,
 * else shifted to fit inside the viewport (keeping a 12px margin) with its height capped and the rest scrolling.
 * It also keeps the calendar inside the viewport sideways. Phones get a bottom sheet from CSS instead.
 */
function useCalendarFit(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = root.current
    if (!element || typeof MutationObserver === 'undefined') return

    function reset(popover: HTMLElement) {
      delete popover.dataset.fit
      for (const property of ['top', 'left', 'right', 'max-height']) popover.style.removeProperty(property)
    }

    function fit() {
      const popover = element?.querySelector<HTMLElement>('[role="dialog"]')
      const anchor = popover?.offsetParent
      if (!popover || !(anchor instanceof HTMLElement)) return
      reset(popover)
      if (window.matchMedia(SHEET_QUERY).matches) return

      const viewport = { width: window.innerWidth, height: window.innerHeight }
      const field = anchor.getBoundingClientRect()
      // offsetHeight ignores the entrance animation's scale, so this is the settled size.
      const height = popover.offsetHeight
      const below = viewport.height - field.bottom - POPOVER_GAP - VIEWPORT_MARGIN
      const above = field.top - POPOVER_GAP - VIEWPORT_MARGIN

      if (height > below) {
        if (height <= above) {
          popover.dataset.fit = 'above'
        } else {
          // Neither side has room: sit as low as fits, never above the top margin, and scroll what is left.
          const room = viewport.height - 2 * VIEWPORT_MARGIN
          const top = Math.max(VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - height)
          popover.dataset.fit = 'scroll'
          popover.style.top = `${top - field.top}px`
          if (height > room) popover.style.maxHeight = `${room}px`
        }
      }

      // Sideways: measured without the animation's transform by offset from the anchor.
      const left = field.left + popover.offsetLeft
      const right = left + popover.offsetWidth
      if (right > viewport.width - VIEWPORT_MARGIN) {
        popover.style.left = `${viewport.width - VIEWPORT_MARGIN - popover.offsetWidth - field.left}px`
        popover.style.right = 'auto'
      } else if (left < VIEWPORT_MARGIN) {
        popover.style.left = `${VIEWPORT_MARGIN - field.left}px`
        popover.style.right = 'auto'
      }
    }

    let open = false
    const observer = new MutationObserver(() => {
      const isOpen = element.querySelector('[role="dialog"]') !== null
      if (isOpen && !open) fit()
      open = isOpen
    })
    observer.observe(element, { childList: true, subtree: true })
    const onResize = () => open && fit()
    window.addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [root])
}

function TeamMark({ team }: { team: Pick<Team, 'name' | 'color'> }) {
  return (
    <span className={styles.teamMark} style={{ ['--team' as string]: team.color }} aria-hidden="true">
      {team.name.slice(0, 1).toUpperCase()}
    </span>
  )
}

/** A text field without chrome that grows with its content and saves when focus leaves it. */
function EditableText({
  value,
  onCommit,
  label,
  placeholder,
  multiline = false,
  required = false,
  className,
}: {
  value: string
  onCommit: (value: string) => void
  label: string
  placeholder?: string
  /** Whether Enter adds a line (true) or saves (false). Ctrl/Cmd+Enter always saves. */
  multiline?: boolean
  /** An emptied required field goes back to its saved value instead of saving. */
  required?: boolean
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  const element = useRef<HTMLTextAreaElement>(null)

  // A new value from outside (a server response, another tab's edit) replaces the draft.
  if (value !== committed) {
    setCommitted(value)
    setDraft(value)
  }

  useAutoHeight(element, draft)

  function commit() {
    const next = multiline ? draft.replace(/\s+$/, '') : draft.trim()
    if (required && !next) return setDraft(value)
    if (next !== value) onCommit(next)
  }

  return (
    <textarea
      ref={element}
      rows={1}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(value)
          // Blur after the revert has rendered, so commit() sees the saved value.
          const target = event.currentTarget
          requestAnimationFrame(() => target.blur())
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      aria-label={label}
      placeholder={placeholder}
      spellCheck
      className={[styles.editable, className].filter(Boolean).join(' ')}
    />
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Activity
 * ---------------------------------------------------------------------------------------------------------------- */

const EVENT: Record<ActivityType, { icon: typeof UserIcon; describe: (event: ActivityEvent) => string }> = {
  created: { icon: PlusSignCircleIcon, describe: () => 'created the issue' },
  assigned: {
    icon: UserIcon,
    describe: (event) =>
      event.target === event.actor ? 'self-assigned the issue' : `assigned the issue to ${event.target ?? 'someone'}`,
  },
  status_changed: { icon: CheckmarkCircle02Icon, describe: (event) => `moved it to ${event.target ?? 'a new status'}` },
  labeled: { icon: Tag01Icon, describe: (event) => `added the label ${event.target ?? ''}`.trimEnd() },
  pull_request_linked: {
    icon: GitPullRequestIcon,
    describe: (event) => `linked pull request ${event.target ?? ''}`.trimEnd(),
  },
  opened: { icon: GitPullRequestIcon, describe: () => 'opened this pull request' },
  review_requested: { icon: ViewIcon, describe: (event) => `requested a review from ${event.target ?? 'a reviewer'}` },
  pushed: { icon: GitCommitIcon, describe: (event) => `pushed ${event.target ?? 'new commits'}` },
  commented: { icon: Comment01Icon, describe: (event) => (event.target ? `commented on ${event.target}` : 'commented') },
  approved: { icon: CheckmarkCircle02Icon, describe: () => 'approved these changes' },
  changes_requested: { icon: CancelCircleIcon, describe: () => 'requested changes' },
  auto_merge_enabled: { icon: FlashIcon, describe: () => 'enabled auto-merge' },
  merged: { icon: GitMergeIcon, describe: (event) => `merged this into ${event.target ?? 'the base branch'}` },
  closed: { icon: GitPullRequestClosedIcon, describe: () => 'closed this pull request' },
}

function AttachmentChip({ attachment, children }: { attachment: Attachment; children?: ReactNode }) {
  return (
    <span className={styles.attachment}>
      <Icon icon={File01Icon} size={14} className={styles.attachmentIcon} />
      <span className={styles.attachmentName}>{attachment.name}</span>
      <span className={styles.attachmentSize}>{formatSize(attachment.size)}</span>
      {children}
    </span>
  )
}

function AttachmentList({ attachments }: { attachments: Attachment[] | undefined }) {
  if (!attachments?.length) return null
  return (
    <ul className={styles.attachments} aria-label="Attachments">
      {attachments.map((attachment, index) => (
        <li key={`${attachment.name}-${index}`}>
          <AttachmentChip attachment={attachment} />
        </li>
      ))}
    </ul>
  )
}

/**
 * Where a comment or reply is written: one box that grows with the text, with attach and send underneath.
 * Ctrl/Cmd+Enter sends; plain Enter adds a line.
 */
function Composer({
  onSubmit,
  placeholder = 'Leave a comment',
  submitLabel = 'Comment',
  autoFocus = false,
  onCancel,
}: {
  onSubmit: (body: string, attachments: Attachment[]) => void
  placeholder?: string
  submitLabel?: string
  autoFocus?: boolean
  /** Shows a Cancel button (for replies); Escape also cancels. */
  onCancel?: () => void
}) {
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const trimmed = body.trim()
  const canSend = trimmed !== '' || files.length > 0

  useAutoHeight(textarea, body)

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? [])
    setFiles((current) => [...current, ...picked])
    // Picking the same file again must still fire a change.
    event.target.value = ''
  }

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (!canSend) return
    onSubmit(
      trimmed,
      files.map((file) => ({ name: file.name, size: file.size })),
    )
    setBody('')
    setFiles([])
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
    } else if (event.key === 'Escape' && onCancel) {
      event.preventDefault()
      onCancel()
    }
  }

  return (
    <form className={styles.composer} onSubmit={submit} onKeyDown={onKeyDown}>
      {files.length > 0 && (
        <ul className={styles.attachments} aria-label="Files to attach">
          {files.map((file, index) => (
            // The same file can be attached twice, so the name alone is not a unique key.
            <li key={`${file.name}-${index}`}>
              <AttachmentChip attachment={file}>
                <button
                  type="button"
                  className={styles.attachmentRemove}
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles((current) => current.filter((_, other) => other !== index))}
                >
                  <Icon icon={Cancel01Icon} size={14} />
                </button>
              </AttachmentChip>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={textarea}
        rows={2}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-label={placeholder}
        className={styles.composerInput}
      />
      <div className={styles.composerBar}>
        <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={addFiles} />
        <Tooltip content="Attach files">
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Attach files"
            onClick={() => fileInput.current?.click()}
          >
            <Icon icon={Attachment01Icon} size={16} />
          </button>
        </Tooltip>
        <span className={styles.composerSpacer} />
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" className={styles.composerButton} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" data-arc-primary="" className={styles.composerButton} disabled={!canSend}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}

function Comment({
  event,
  onReply,
}: {
  event: ActivityEvent
  onReply: (body: string, attachments: Attachment[]) => void
}) {
  const [replying, setReplying] = useState(false)
  const replies = event.replies ?? []
  const meta = EVENT[event.type]
  const verb = event.type === 'commented' && !event.target ? null : meta.describe(event)

  return (
    <article className={styles.comment} aria-label={`Comment by ${event.actor}`}>
      <header className={styles.commentHead}>
        <span className={styles.actor}>{event.actor}</span>
        {verb && <span className={styles.eventText}>{verb}</span>}
        <span className={styles.time}>{event.time}</span>
      </header>
      {event.body && <p className={styles.commentBody}>{event.body}</p>}
      <AttachmentList attachments={event.attachments} />

      {replies.length > 0 && (
        <ul className={styles.replies} aria-label="Replies">
          {replies.map((reply) => (
            <li key={reply.id} className={styles.reply}>
              <Avatar name={reply.actor} size="sm" className={styles.replyAvatar} />
              <div className={styles.replyMain}>
                <div className={styles.commentHead}>
                  <span className={styles.actor}>{reply.actor}</span>
                  <span className={styles.time}>{reply.time}</span>
                </div>
                {reply.body && <p className={styles.commentBody}>{reply.body}</p>}
                <AttachmentList attachments={reply.attachments} />
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className={styles.replyArea}>
        {replying ? (
          <Composer
            autoFocus
            placeholder={`Reply to ${event.actor}`}
            submitLabel="Reply"
            onCancel={() => setReplying(false)}
            onSubmit={(body, attachments) => {
              onReply(body, attachments)
              setReplying(false)
            }}
          />
        ) : (
          <button type="button" className={styles.replyButton} onClick={() => setReplying(true)}>
            <Icon icon={ArrowTurnBackwardIcon} size={14} />
            Reply
          </button>
        )}
      </div>
    </article>
  )
}

/** The issue's history, oldest first: changes as quiet one-line events, comments as cards. */
function Activity({
  events,
  onReply,
}: {
  events: ActivityEvent[]
  onReply: (eventId: string, body: string, attachments: Attachment[]) => void
}) {
  if (events.length === 0) return <p className={styles.muted}>No activity yet.</p>
  return (
    <ol className={styles.timeline}>
      {events.map((event) => {
        const meta = EVENT[event.type]
        // Anything with text (comments, reviews) is a conversation and can be replied to.
        if (event.body) {
          return (
            <li key={event.id} className={styles.entry} data-kind="comment">
              <span className={styles.entryMark}>
                <Avatar name={event.actor} size="sm" className={styles.entryAvatar} />
              </span>
              <Comment
                event={event}
                onReply={(body, attachments) => onReply(event.id, body, attachments)}
              />
            </li>
          )
        }
        const status = event.type === 'status_changed' ? STATUS_BY_LABEL[event.target?.toLowerCase() ?? ''] : undefined
        return (
          <li key={event.id} className={styles.entry}>
            <span className={styles.entryMark}>
              <span className={styles.entryIcon}>
                {status ? (
                  <StatusGlyph status={status} className={issueStyles.glyph} />
                ) : (
                  <Icon icon={meta.icon} size={14} />
                )}
              </span>
            </span>
            <div className={styles.eventMain}>
              <p className={styles.eventLine}>
                <span className={styles.actor}>{event.actor}</span> <span className={styles.eventText}>{meta.describe(event)}</span>
                <span className={styles.time}>{event.time}</span>
              </p>
              <AttachmentList attachments={event.attachments} />
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Properties
 * ---------------------------------------------------------------------------------------------------------------- */

/** One labelled property; the value is usually a button that opens a menu. */
function Property({ label, children, align }: { label: string; children: ReactNode; align?: 'top' }) {
  return (
    <div className={styles.prop} data-align={align}>
      <dt className={styles.propLabel}>{label}</dt>
      <dd className={styles.propValue}>{children}</dd>
    </div>
  )
}

const PR_ICON: Record<PullRequestState, typeof UserIcon> = {
  draft: GitPullRequestDraftIcon,
  open: GitPullRequestIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
}

function IssueRefs({ title, issues }: { title: string; issues: IssueRef[] }) {
  if (issues.length === 0) return null
  return (
    <div className={styles.refGroup}>
      <h3 className={styles.refTitle}>{title}</h3>
      <ul className={styles.refList}>
        {issues.map((ref) => (
          <li key={ref.key}>
            <Link to="/arc/issues/$issueKey" params={{ issueKey: ref.key }} className={styles.ref} title={ref.title}>
              <StatusGlyph status={ref.status} className={issueStyles.glyph} />
              <span className={styles.refKey}>{ref.key}</span>
              <span className={styles.refText}>{ref.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PullRequestRefs({ pullRequests }: { pullRequests: PullRequestRef[] }) {
  if (pullRequests.length === 0) return null
  return (
    <div className={styles.refGroup}>
      <h3 className={styles.refTitle}>Pull requests</h3>
      <ul className={styles.refList}>
        {pullRequests.map((pr) => (
          <li key={`${pr.repo}#${pr.number}`}>
            <span className={styles.ref} title={`${pr.repo}: ${pr.title} (${pr.state})`}>
              <Icon icon={PR_ICON[pr.state]} size={16} className={styles.prIcon} data-pr-state={pr.state} />
              <span className={styles.refKey}>#{pr.number}</span>
              <span className={styles.refText}>{pr.title}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Properties({ issue, onChange }: { issue: Issue; onChange: (patch: IssuePatch) => void }) {
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === issue.teamId)
  const members = useQuery(membersQuery).data ?? []
  const knownLabels = useQuery(labelsQuery).data ?? []
  const knownProjects = useQuery(projectsQuery).data ?? []
  const createLabel = useCreateLabel()
  const createProject = useCreateProject()

  // Values on the issue that the lists do not have (yet) are still offered, ticked.
  const people =
    issue.assignee && !members.some((member) => member.id === issue.assignee?.id) ? [issue.assignee, ...members] : members
  const labels = [...knownLabels, ...issue.labels.filter((label) => !knownLabels.some((known) => known.id === label.id))]
  const projects =
    issue.project && !knownProjects.some((project) => project.id === issue.project?.id)
      ? [issue.project, ...knownProjects]
      : knownProjects
  const overdue = isOverdue(issue)
  const deadlineField = useRef<HTMLDivElement>(null)
  useCalendarFit(deadlineField)
  const hasRelations =
    issue.linkedPullRequests.length + issue.blockedBy.length + issue.blocking.length + issue.related.length > 0

  return (
    <>
      <section className={styles.sideSection} aria-labelledby="issue-properties">
        <h2 id="issue-properties" className={styles.sideHeading}>
          Properties
        </h2>
        <dl className={styles.props}>
          <Property label="Status">
            <PickMenu
              label="Status"
              options={statusOptions()}
              value={issue.status}
              onChange={(status) => status !== issue.status && onChange({ status: status as IssueStatus })}
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Status: ${ISSUE_STATUS_LABEL[issue.status]}`}>
                  <StatusGlyph status={issue.status} className={issueStyles.glyph} />
                  <span className={styles.propText}>{ISSUE_STATUS_LABEL[issue.status]}</span>
                </button>
              }
            />
          </Property>
          <Property label="Priority">
            <PickMenu
              label="Priority"
              options={priorityOptions()}
              value={issue.priority}
              onChange={(priority) =>
                priority !== issue.priority && onChange({ priority: priority as Issue['priority'] })
              }
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Priority: ${PRIORITY_LABEL[issue.priority]}`}>
                  <PriorityGlyph priority={issue.priority} className={issueStyles.glyph} />
                  <span className={styles.propText} data-muted={issue.priority === 'none' || undefined}>
                    {PRIORITY_LABEL[issue.priority]}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Assignee">
            <PickMenu
              label="Assignee"
              options={peopleOptions(people)}
              value={issue.assignee?.id ?? NONE}
              onChange={(id) => {
                if (id === (issue.assignee?.id ?? NONE)) return
                const person = people.find((member) => member.id === id)
                onChange({ assignee: person ? { id: person.id, name: person.name } : null })
              }}
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Assignee: ${issue.assignee?.name ?? 'Unassigned'}`}>
                  {issue.assignee ? (
                    <Avatar name={issue.assignee.name} size="sm" className={styles.propAvatar} />
                  ) : (
                    <UnassignedMark className={styles.propUnassigned} />
                  )}
                  <span className={styles.propText} data-muted={!issue.assignee || undefined}>
                    {issue.assignee?.name ?? 'Unassigned'}
                  </span>
                </button>
              }
            />
          </Property>
          <Property label="Deadline">
            <div ref={deadlineField} className={styles.deadlineField}>
            <DatePicker
              label="Deadline"
              placeholder="No deadline"
              className={styles.deadline}
              data-overdue={overdue || undefined}
              value={issue.deadline ? fromISODate(issue.deadline) : undefined}
              onChange={(date) => {
                const deadline = date ? toISODate(date) : null
                if (deadline !== issue.deadline) onChange({ deadline })
              }}
              showToday
            />
            </div>
          </Property>
          <Property label="Labels" align="top">
            <MultiMenu
              label="Labels"
              options={labels.map((label) => ({ value: label.id, label: label.name }))}
              value={issue.labels.map((label) => label.id)}
              onChange={(ids) => onChange({ labels: labels.filter((label) => ids.includes(label.id)) })}
              empty="No labels yet"
              footer={
                <MenuCreateField
                  placeholder="New label"
                  pending={createLabel.isPending}
                  error={createLabel.error}
                  // A new label goes onto the issue straight away.
                  onCreate={(name) =>
                    createLabel.mutate(name, { onSuccess: (label) => onChange({ labels: [...issue.labels, label] }) })
                  }
                />
              }
              trigger={
                <button
                  type="button"
                  className={`${styles.propButton} ${styles.labelsButton}`}
                  aria-label={
                    issue.labels.length > 0
                      ? `Labels: ${issue.labels.map((label) => label.name).join(', ')}`
                      : 'Labels: none'
                  }
                >
                  {issue.labels.length > 0 ? (
                    issue.labels.map((label) => (
                      <span key={label.id} className={styles.labelPill}>
                        {label.name}
                      </span>
                    ))
                  ) : (
                    <>
                      <Icon icon={Tag01Icon} size={16} className={styles.propIcon} />
                      <span className={styles.propText} data-muted="">
                        Add labels
                      </span>
                    </>
                  )}
                </button>
              }
            />
          </Property>
          <Property label="Project">
            <PickMenu
              label="Project"
              options={[
                { value: NONE, label: 'No project' },
                ...projects.map((project) => ({
                  value: project.id,
                  label: project.name,
                  icon: <Icon icon={Folder01Icon} size={16} />,
                })),
              ]}
              value={issue.project?.id ?? NONE}
              onChange={(id) => {
                if (id === (issue.project?.id ?? NONE)) return
                const project = projects.find((candidate) => candidate.id === id)
                onChange({ project: project ? { id: project.id, name: project.name } : null })
              }}
              footer={
                <MenuCreateField
                  placeholder="New project"
                  pending={createProject.isPending}
                  error={createProject.error}
                  // A new project is chosen straight away.
                  onCreate={(name) =>
                    createProject.mutate(
                      { name },
                      { onSuccess: (project) => onChange({ project: { id: project.id, name: project.name } }) },
                    )
                  }
                />
              }
              trigger={
                <button type="button" className={styles.propButton} aria-label={`Project: ${issue.project?.name ?? 'none'}`}>
                  <Icon icon={Folder01Icon} size={16} className={styles.propIcon} />
                  <span className={styles.propText} data-muted={!issue.project || undefined}>
                    {issue.project?.name ?? 'No project'}
                  </span>
                </button>
              }
            />
          </Property>
          {/* Moving an issue to another team would change its key, so the team is shown, not edited. */}
          <Property label="Team">
            <span className={styles.propStatic} title="The team is fixed once an issue is filed">
              {team ? <TeamMark team={team} /> : null}
              <span className={styles.propText}>{team?.name ?? issue.teamId}</span>
            </span>
          </Property>
        </dl>
      </section>

      <section className={styles.sideSection} aria-labelledby="issue-relations">
        <h2 id="issue-relations" className={styles.sideHeading}>
          Relations
        </h2>
        {hasRelations ? (
          <div className={styles.refs}>
            <PullRequestRefs pullRequests={issue.linkedPullRequests} />
            <IssueRefs title="Blocked by" issues={issue.blockedBy} />
            <IssueRefs title="Blocking" issues={issue.blocking} />
            <IssueRefs title="Related" issues={issue.related} />
          </div>
        ) : (
          <p className={styles.muted}>No linked pull requests, blockers or related issues.</p>
        )}
      </section>
    </>
  )
}

/* ------------------------------------------------------------------------------------------------------------------
 * Page
 * ---------------------------------------------------------------------------------------------------------------- */

function LoadedIssue({ issue }: { issue: Issue }) {
  const updateIssue = useUpdateIssue(issue.key)
  const addComment = useAddComment(issue.key)
  const change = (patch: IssuePatch) => updateIssue.mutate(patch)
  const comments = issue.activity.filter((event) => event.body).length

  return (
    <div className={styles.scroll}>
      {(updateIssue.isError || addComment.isError) && (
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
          <EditableText
            value={issue.description}
            onCommit={(description) => change({ description })}
            label="Description"
            placeholder="Add a description…"
            multiline
            className={styles.description}
          />
        </section>

        <aside className={styles.side} aria-label="Issue properties">
          <div className={styles.sideInner}>
            <Properties issue={issue} onChange={change} />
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
          <Activity
            events={issue.activity}
            onReply={(parentId, body, attachments) => addComment.mutate({ body, attachments, parentId })}
          />
          <div className={styles.newComment}>
            <Composer onSubmit={(body, attachments) => addComment.mutate({ body, attachments })} />
          </div>
        </section>
      </div>
    </div>
  )
}

function LoadingIssue() {
  return (
    <div className={styles.scroll} aria-busy="true" aria-label="Loading issue">
      <div className={styles.layout} aria-hidden="true">
        <div className={styles.head}>
          <span className={styles.placeholder} style={{ width: '62%', height: 20 }} />
          <span className={styles.placeholder} style={{ width: '92%' }} />
          <span className={styles.placeholder} style={{ width: '78%' }} />
        </div>
        <div className={styles.side}>
          <div className={styles.sideInner}>
            {[54, 46, 60, 40, 52].map((width, index) => (
              <span key={index} className={styles.placeholderRow}>
                <span className={styles.placeholder} style={{ width: 56 }} />
                <span className={styles.placeholder} style={{ width: `${width}%` }} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Arc version of an issue's page: title, description and activity beside its properties. */
export function ArcIssueDetailPage({ issueKey, onOpenNavigation }: { issueKey: string; onOpenNavigation: () => void }) {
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
  const teamId = (issue.data ?? (deleting ? shown.current : undefined))?.teamId
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === teamId)

  function confirmDelete() {
    setDeleting(true)
    // Stop any fetch of this issue that is already running, so it cannot land after the delete.
    void queryClient.cancelQueries({ queryKey: issueQuery(issueKey).queryKey })
    deleteIssue.mutate(undefined, {
      onSuccess: () => {
        setConfirmingDelete(false)
        void navigate({ to: '/arc/issues' })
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
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: '/arc/issues' })}>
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
          <Link to="/arc/issues" className={styles.back}>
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
                className={`${menuStyles.menu} ${issueStyles.menu}`}
                align="end"
                sideOffset={6}
                collisionPadding={12}
              >
                <Menu.Item
                  className={`${menuStyles.item} ${issueStyles.menuItem} ${styles.dangerItem}`}
                  onSelect={() => setConfirmingDelete(true)}
                >
                  <span className={`${menuStyles.icon} ${issueStyles.menuIcon}`} aria-hidden="true">
                    <Icon icon={Delete02Icon} size={16} />
                  </span>
                  <span className={issueStyles.menuLabel}>Delete issue</span>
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
          description="This permanently deletes the issue with its comments and activity. It cannot be undone."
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
