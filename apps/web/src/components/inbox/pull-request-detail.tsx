import {
  IconArrowRight,
  IconChevronRight,
  IconCircleCheckFilled,
  IconCircleXFilled,
  IconClockFilled,
  IconGitBranch,
  IconTagFilled,
  type Icon,
} from '@tabler/icons-react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  FILE_CATEGORIES,
  type Attachment,
  type ChecksState,
  type DiffFile,
  type PullRequest,
  type ReviewState,
} from '@/lib/inbox-data'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { CommentComposer } from './comment-composer'
import { Chip, PersonAvatar, Section, SidebarSection } from './detail-parts'
import { PULL_REQUEST_STATE } from './subject-state'
import { ActivityTimeline } from './activity-timeline'
import {
  DiffFileActionsContext,
  PullRequestDiff,
  type DiffFileActions,
} from './pull-request-diff'
import { PullRequestGuide } from './pull-request-guide'

const CHECKS: Record<ChecksState, { label: string; icon: Icon; className: string }> = {
  passing: { label: 'Checks passing', icon: IconCircleCheckFilled, className: 'text-emerald-400' },
  failing: { label: 'Checks failing', icon: IconCircleXFilled, className: 'text-red-400' },
  pending: { label: 'Checks running', icon: IconClockFilled, className: 'text-amber-400' },
}

const REVIEW: Record<ReviewState, { label: string; icon: Icon; className: string }> = {
  approved: { label: 'Approved', icon: IconCircleCheckFilled, className: 'text-emerald-400' },
  changes_requested: {
    label: 'Changes requested',
    icon: IconCircleXFilled,
    className: 'text-red-400',
  },
  pending: { label: 'Review pending', icon: IconClockFilled, className: 'text-muted-foreground' },
}

const CHECK_RUN: Record<ChecksState, { label: string; icon: Icon; className: string }> = {
  passing: { label: 'Passed', icon: IconCircleCheckFilled, className: 'text-emerald-400' },
  failing: { label: 'Failed', icon: IconCircleXFilled, className: 'text-red-400' },
  pending: { label: 'Running', icon: IconClockFilled, className: 'text-amber-400' },
}

function sum(files: DiffFile[], key: 'additions' | 'deletions') {
  return files.reduce((total, file) => total + file[key], 0)
}

function DiffCount({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="ml-auto flex shrink-0 gap-1 font-mono text-xs tabular-nums">
      <span className="text-emerald-400">+{additions}</span>
      <span className="text-red-400">−{deletions}</span>
    </span>
  )
}

function PullRequestSidebar({ pullRequest }: { pullRequest: PullRequest }) {
  const state = PULL_REQUEST_STATE[pullRequest.state]
  const checks = CHECKS[pullRequest.checks]

  return (
    <aside
      aria-label="Pull request details"
      className="flex w-full shrink-0 flex-col gap-6 border-border p-6 text-sm @2xl:w-80 @2xl:border-l @max-2xl:border-t"
    >
      <SidebarSection title="Status">
        <div className="flex items-center gap-2">
          <state.icon className={cn('size-4 shrink-0', state.className)} />
          {state.label}
        </div>
      </SidebarSection>

      <SidebarSection title="Reviewers">
        {pullRequest.reviewers.length === 0 && (
          <p className="text-muted-foreground">No reviewers</p>
        )}
        <ul className="flex flex-col gap-2">
          {pullRequest.reviewers.map((reviewer) => {
            const review = REVIEW[reviewer.state]
            return (
              <li key={reviewer.name} className="flex items-center gap-2">
                <PersonAvatar name={reviewer.name} />
                <span className="truncate">{reviewer.name}</span>
                <review.icon
                  role="img"
                  aria-label={review.label}
                  title={review.label}
                  className={cn('ml-auto size-4 shrink-0', review.className)}
                />
              </li>
            )
          })}
        </ul>
      </SidebarSection>

      <SidebarSection title="Checks">
        <div className="flex items-center gap-2">
          <checks.icon className={cn('size-4 shrink-0', checks.className)} />
          {checks.label}
        </div>
        <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          {pullRequest.checkRuns.map((run) => {
            const result = CHECK_RUN[run.state]
            return (
              <li key={run.name} className="flex items-center gap-2">
                <result.icon
                  role="img"
                  aria-label={result.label}
                  className={cn('size-3.5 shrink-0', result.className)}
                />
                <span className="truncate">{run.name}</span>
                <span className="ml-auto shrink-0 tabular-nums">{run.duration}</span>
              </li>
            )
          })}
        </ul>
      </SidebarSection>

      <SidebarSection title={`Files changed · ${pullRequest.files.length}`}>
        <ul className="-mx-2 flex flex-col">
          {FILE_CATEGORIES.map((category) => {
            const files = pullRequest.files.filter((file) => file.category === category.value)
            if (files.length === 0) return null
            return (
              <li key={category.value}>
                <Collapsible className="group/files">
                  <CollapsibleTrigger className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring">
                    <IconChevronRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/files:rotate-90"
                    />
                    <span className="truncate">{category.label}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{files.length}</span>
                    <DiffCount
                      additions={sum(files, 'additions')}
                      deletions={sum(files, 'deletions')}
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ul className="flex flex-col gap-1.5 py-1.5 pr-2 pl-7 font-mono text-xs">
                      {files.map((file) => (
                        <li key={file.path} className="flex items-center gap-2">
                          {/* Show the end of long paths, since the file name matters most. */}
                          <span
                            className="truncate text-muted-foreground [direction:rtl]"
                            title={file.path}
                          >
                            <bdi>{file.path}</bdi>
                          </span>
                          <DiffCount additions={file.additions} deletions={file.deletions} />
                        </li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            )
          })}
        </ul>
      </SidebarSection>
    </aside>
  )
}

function PullRequestOverview({
  pullRequest,
  onAddComment,
  onReply,
}: {
  pullRequest: PullRequest
  onAddComment: (body: string, attachments: Attachment[]) => void
  onReply: (eventId: string, body: string, attachments: Attachment[]) => void
}) {
  return (
    // A container query, so the sidebar drops below when the detail pane itself is narrow.
    <div className="@container">
      <div className="flex flex-col @2xl:flex-row">
        <article className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col gap-8 p-6">
          <header className="flex flex-col gap-3">
            <h2 className="text-xl font-semibold">{pullRequest.title}</h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip>
                <PersonAvatar name={pullRequest.author} className="size-4" />
                {pullRequest.author}
              </Chip>
              {pullRequest.labels.map((label) => (
                <Chip key={label}>
                  <IconTagFilled className="text-muted-foreground" />
                  {label}
                </Chip>
              ))}
              <div className="ml-1 flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
                <IconGitBranch className="size-3.5 shrink-0" />
                <span className="truncate">{pullRequest.sourceBranch}</span>
                <IconArrowRight className="size-3.5 shrink-0" aria-label="into" />
                <span className="shrink-0">{pullRequest.targetBranch}</span>
              </div>
            </div>
          </header>

          <p className="text-sm leading-relaxed whitespace-pre-line">{pullRequest.description}</p>

          <Section title="Activity">
            <ActivityTimeline events={pullRequest.activity} onReply={onReply} />
            <CommentComposer onSubmit={onAddComment} />
          </Section>
        </article>
        <PullRequestSidebar pullRequest={pullRequest} />
      </div>
    </div>
  )
}

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'guide', label: 'Guide' },
  { value: 'diff', label: 'Diff' },
]

// The `dark:` duplicates are needed to override the dark-mode active styles built into TabsTrigger.
const pill =
  'h-7 flex-none rounded-full border-border px-3 text-xs data-active:border-transparent data-active:bg-secondary data-active:text-secondary-foreground data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-secondary'

export function PullRequestDetail({
  pullRequest,
  onChange,
  onAddComment,
  onReply,
}: {
  pullRequest: PullRequest
  onChange: (pullRequest: PullRequest) => void
  /** `file` is set when the comment is about one changed file rather than the whole pull request. */
  onAddComment: (body: string, attachments: Attachment[], file?: string) => void
  onReply: (eventId: string, body: string, attachments: Attachment[]) => void
}) {
  const diffFileActions: DiffFileActions = {
    filesUrl: `${pullRequest.url}/files`,
    onReviewedChange: (path, reviewed) =>
      onChange({
        ...pullRequest,
        files: pullRequest.files.map((file) => (file.path === path ? { ...file, reviewed } : file)),
      }),
    onComment: (path, body, attachments) => onAddComment(body, attachments, path),
    // Placeholder: there is no chat to mention the file in yet.
    onMention: () => {},
  }

  return (
    <DiffFileActionsContext value={diffFileActions}>
      <Tabs defaultValue="overview" className="gap-0">
        <div className="px-4 pt-3">
          {/* Restyled from shadcn's joined segmented control into separate pills. */}
          <TabsList className="h-auto gap-1.5 bg-transparent p-0 group-data-horizontal/tabs:h-auto">
            {TABS.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value} className={pill}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview">
          <PullRequestOverview
            pullRequest={pullRequest}
            onAddComment={onAddComment}
            onReply={onReply}
          />
        </TabsContent>
        <TabsContent value="guide">
          <PullRequestGuide pullRequest={pullRequest} />
        </TabsContent>
        <TabsContent value="diff">
          <PullRequestDiff files={pullRequest.files} />
        </TabsContent>
      </Tabs>
    </DiffFileActionsContext>
  )
}
