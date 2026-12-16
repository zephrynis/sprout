import { useQuery } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AssigneePicker,
  DeadlinePicker,
  LabelsPicker,
  PriorityPicker,
  ProjectPicker,
  StatusPicker,
} from '@/components/issues/property-pickers'
import { TeamIcon } from '@/components/team-icon'
import type { IssuePatch } from '@/lib/api/client'
import { teamsQuery } from '@/lib/api/queries'
import type { Attachment, Issue, IssueRef, PullRequestRef } from '@/lib/inbox-data'
import { cn } from '@/lib/utils'
import { ActivityTimeline } from './activity-timeline'
import { CommentComposer } from './comment-composer'
import { Section, SidebarSection } from './detail-parts'
import { ISSUE_STATUS, PULL_REQUEST_STATE } from './subject-state'

const NONE = <span className="text-muted-foreground">None</span>

/** One labelled value in the Properties section. */
function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2">
      <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center">{children}</dd>
    </div>
  )
}

function IssueRefList({ issues }: { issues: IssueRef[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {issues.map((issue) => {
        const status = ISSUE_STATUS[issue.status]
        return (
          <li key={issue.key} className="flex items-center gap-2">
            <status.icon
              role="img"
              aria-label={status.label}
              title={status.label}
              className={cn('size-4 shrink-0', status.className)}
            />
            <span className="shrink-0 text-muted-foreground tabular-nums">{issue.key}</span>
            <span className="truncate" title={issue.title}>
              {issue.title}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function PullRequestRefList({ pullRequests }: { pullRequests: PullRequestRef[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {pullRequests.map((pullRequest) => {
        const state = PULL_REQUEST_STATE[pullRequest.state]
        return (
          <li key={`${pullRequest.repo}#${pullRequest.number}`} className="flex items-center gap-2">
            <state.icon
              role="img"
              aria-label={state.label}
              title={state.label}
              className={cn('size-4 shrink-0', state.className)}
            />
            <span className="shrink-0 text-muted-foreground tabular-nums">
              #{pullRequest.number}
            </span>
            <span className="truncate" title={`${pullRequest.repo}: ${pullRequest.title}`}>
              {pullRequest.title}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function TeamValue({ teamId }: { teamId: string }) {
  const team = useQuery(teamsQuery).data?.find((candidate) => candidate.id === teamId)
  if (!team) return <span className="text-muted-foreground">{teamId}</span>
  return (
    <span className="flex min-w-0 items-center gap-2">
      <TeamIcon team={team} />
      <span className="truncate">{team.name}</span>
    </span>
  )
}

function IssueSidebar({ issue, onChange }: { issue: Issue; onChange: (patch: IssuePatch) => void }) {
  return (
    <aside
      aria-label="Issue details"
      className="flex w-full shrink-0 flex-col gap-6 border-border p-6 text-sm @2xl:w-80 @2xl:border-l @max-2xl:border-t"
    >
      <SidebarSection title="Linked pull requests">
        {issue.linkedPullRequests.length > 0 ? (
          <PullRequestRefList pullRequests={issue.linkedPullRequests} />
        ) : (
          NONE
        )}
      </SidebarSection>

      <SidebarSection title="Properties">
        <dl className="flex flex-col gap-0.5">
          <Property label="Status">
            <StatusPicker value={issue.status} onChange={(status) => onChange({ status })} />
          </Property>
          {/* Moving an issue to another team would change its key, so the team is fixed for now. */}
          <Property label="Team">
            <TeamValue teamId={issue.teamId} />
          </Property>
          <Property label="Priority">
            <PriorityPicker value={issue.priority} onChange={(priority) => onChange({ priority })} />
          </Property>
          <Property label="Assignee">
            <AssigneePicker value={issue.assignee} onChange={(assignee) => onChange({ assignee })} />
          </Property>
          <Property label="Deadline">
            <DeadlinePicker value={issue.deadline} onChange={(deadline) => onChange({ deadline })} />
          </Property>
        </dl>
      </SidebarSection>

      <SidebarSection title="Labels">
        <LabelsPicker value={issue.labels} onChange={(labels) => onChange({ labels })} />
      </SidebarSection>

      <SidebarSection title="Project">
        <ProjectPicker value={issue.project} onChange={(project) => onChange({ project })} />
      </SidebarSection>

      <SidebarSection title="Blocked by">
        {issue.blockedBy.length > 0 ? <IssueRefList issues={issue.blockedBy} /> : NONE}
      </SidebarSection>

      <SidebarSection title="Blocking">
        {issue.blocking.length > 0 ? <IssueRefList issues={issue.blocking} /> : NONE}
      </SidebarSection>

      <SidebarSection title="Related issues">
        {issue.related.length > 0 ? <IssueRefList issues={issue.related} /> : NONE}
      </SidebarSection>
    </aside>
  )
}

/** A borderless text field that grows with its content and saves when focus leaves it. */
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
  /** Whether Enter adds a line (true) or saves (false). */
  multiline?: boolean
  /** An emptied required field reverts to its previous value instead of saving. */
  required?: boolean
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  const element = useRef<HTMLTextAreaElement>(null)

  // Pick up a new value from outside (another issue, or a server response) without an effect.
  if (value !== committed) {
    setCommitted(value)
    setDraft(value)
  }

  // Fit the height to the text. Reset to auto first so the field can also shrink.
  useLayoutEffect(() => {
    const textarea = element.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  }, [draft])

  function commit() {
    const next = multiline ? draft : draft.trim()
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
          event.currentTarget.blur()
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      aria-label={label}
      placeholder={placeholder}
      className={cn(
        '-mx-2 resize-none rounded-md bg-transparent px-2 py-1 outline-none placeholder:text-muted-foreground hover:bg-accent/30 focus:bg-accent/30',
        className,
      )}
    />
  )
}

/** An issue's title, description, activity and details sidebar. Used by the inbox and the issue page. */
export function IssueDetail({
  issue,
  onChange,
  onAddComment,
  onReply,
}: {
  issue: Issue
  /** Called with the fields to change when the title, description or a property is edited. */
  onChange: (patch: IssuePatch) => void
  onAddComment: (body: string, attachments: Attachment[]) => void
  onReply: (eventId: string, body: string, attachments: Attachment[]) => void
}) {
  return (
    // A container query, so the sidebar drops below when the detail pane itself is narrow.
    <div className="@container">
      <div className="flex flex-col @2xl:flex-row">
        <article className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col gap-6 p-6">
          <EditableText
            value={issue.title}
            onCommit={(title) => onChange({ title })}
            label="Title"
            required
            className="text-xl font-semibold"
          />

          <EditableText
            value={issue.description}
            onCommit={(description) => onChange({ description })}
            label="Description"
            placeholder="Add a description"
            multiline
            className="min-h-16 text-sm leading-relaxed"
          />

          <Section title="Activity">
            <ActivityTimeline events={issue.activity} onReply={onReply} />
            <CommentComposer onSubmit={onAddComment} />
          </Section>
        </article>
        <IssueSidebar issue={issue} onChange={onChange} />
      </div>
    </div>
  )
}
