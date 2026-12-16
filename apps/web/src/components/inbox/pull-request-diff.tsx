import {
  IconAt,
  IconBrandGithubFilled,
  IconCheck,
  IconDots,
  IconMessageFilled,
} from '@tabler/icons-react'
import { createContext, useContext, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  FILE_CATEGORIES,
  type Attachment,
  type DiffFile,
  type DiffLine,
} from '@/lib/inbox-data'
import { cn } from '@/lib/utils'
import { CommentComposer } from './comment-composer'

const LINE_STYLE: Record<DiffLine['type'], { marker: string; className: string }> = {
  add: { marker: '+', className: 'bg-emerald-500/10 text-emerald-300' },
  remove: { marker: '−', className: 'bg-red-500/10 text-red-300' },
  context: { marker: ' ', className: 'text-muted-foreground' },
}

/** What the controls on a diff box do. Provided once per pull request, above the Guide and Diff tabs. */
export interface DiffFileActions {
  /** Web address of the pull request's changed-files page on the git host. */
  filesUrl: string
  onReviewedChange: (path: string, reviewed: boolean) => void
  onComment: (path: string, body: string, attachments: Attachment[]) => void
  onMention: (path: string) => void
}

export const DiffFileActionsContext = createContext<DiffFileActions | null>(null)

export function DiffFileView({ file }: { file: DiffFile }) {
  const actions = useContext(DiffFileActionsContext)
  const [commenting, setCommenting] = useState(false)
  /** Set while the menu closes after "Comment on file", so focus goes to the comment box, not back to the menu button. */
  const focusComposer = useRef(false)
  const reviewedId = useId()
  const reviewed = file.reviewed === true

  return (
    <section aria-label={file.path} className="overflow-hidden rounded-lg border">
      <header
        className={cn(
          'flex h-9 items-center gap-2 bg-muted/40 pr-1 pl-3 font-mono text-xs',
          // The header is the whole box when the diff is folded away, so it needs no divider then.
          (!reviewed || commenting) && 'border-b',
        )}
      >
        <span className={cn('truncate', reviewed && 'text-muted-foreground')}>{file.path}</span>
        <span className="flex shrink-0 gap-1.5 tabular-nums">
          <span className="text-emerald-400">+{file.additions}</span>
          <span className="text-red-400">−{file.deletions}</span>
        </span>
        {actions && (
          <div className="ml-auto flex shrink-0 items-center gap-1 font-sans">
            <label
              htmlFor={reviewedId}
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground hover:text-foreground"
            >
              <Checkbox
                id={reviewedId}
                checked={reviewed}
                onCheckedChange={(checked) => actions.onReviewedChange(file.path, checked === true)}
              />
              Reviewed
            </label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Actions for ${file.path}`}
                  className="text-muted-foreground"
                >
                  <IconDots />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="min-w-48"
                onCloseAutoFocus={(event) => {
                  if (focusComposer.current) event.preventDefault()
                  focusComposer.current = false
                }}
              >
                <DropdownMenuItem
                  onSelect={() => {
                    focusComposer.current = true
                    setCommenting(true)
                  }}
                >
                  <IconMessageFilled />
                  Comment on file
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onMention(file.path)}>
                  <IconAt />
                  Mention in chat
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={actions.filesUrl} target="_blank" rel="noreferrer">
                    <IconBrandGithubFilled />
                    Open in GitHub
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>
      {commenting && actions && (
        <div className={cn('flex flex-col gap-2 p-2', !reviewed && 'border-b')}>
          <CommentComposer
            autoFocus
            placeholder={`Comment on ${file.path}`}
            onSubmit={(body, attachments) => {
              actions.onComment(file.path, body, attachments)
              setCommenting(false)
            }}
          />
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setCommenting(false)}
            className="self-end text-muted-foreground"
          >
            Cancel
          </Button>
        </div>
      )}
      {/* A reviewed file folds its diff away, leaving the header as a one-line summary. */}
      {!reviewed && (
        <pre className="overflow-x-auto py-1 font-mono text-xs leading-5">
          {file.lines.map((line, index) => {
            const style = LINE_STYLE[line.type]
            return (
              // Lines never reorder, so their position is a stable key.
              <div key={index} className={cn('flex min-w-max px-3', style.className)}>
                <span aria-hidden="true" className="w-4 shrink-0 select-none">
                  {style.marker}
                </span>
                <span>{line.text}</span>
              </div>
            )
          })}
        </pre>
      )}
    </section>
  )
}

/** Every changed file: a list of them on the left, their diffs on the right. */
export function PullRequestDiff({ files }: { files: DiffFile[] }) {
  const diffRefs = useRef(new Map<string, HTMLElement>())

  if (files.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No changed files.</p>
  }

  // Diffs follow the same grouped order as the list beside them.
  const ordered = FILE_CATEGORIES.flatMap((category) =>
    files.filter((file) => file.category === category.value),
  )

  return (
    // A container query, so the file list moves above the diffs when the detail pane itself is narrow.
    <div className="@container">
      <div className="flex flex-col @2xl:flex-row @2xl:items-start">
        <nav
          aria-label="Changed files"
          className="flex w-full shrink-0 flex-col gap-4 p-4 @2xl:sticky @2xl:top-0 @2xl:max-h-[calc(100svh-6rem)] @2xl:w-72 @2xl:overflow-y-auto"
        >
          {FILE_CATEGORIES.map((category) => {
            const group = files.filter((file) => file.category === category.value)
            if (group.length === 0) return null
            return (
              <section key={category.value} className="flex flex-col gap-1">
                <h3 className="px-2 text-xs font-medium text-muted-foreground">{category.label}</h3>
                <ul className="flex flex-col">
                  {group.map((file) => (
                    <li key={file.path}>
                      <button
                        type="button"
                        onClick={() =>
                          diffRefs.current
                            .get(file.path)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                        }
                        className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left font-mono text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {/* Show the end of long paths, since the file name matters most. */}
                        <span
                          className={cn(
                            'truncate [direction:rtl]',
                            file.reviewed && 'text-muted-foreground',
                          )}
                          title={file.path}
                        >
                          <bdi>{file.path}</bdi>
                        </span>
                        <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
                          {file.reviewed && (
                            <IconCheck
                              role="img"
                              aria-label="Reviewed"
                              className="size-3.5 text-muted-foreground"
                            />
                          )}
                          <span className="text-emerald-400">+{file.additions}</span>
                          <span className="text-red-400">−{file.deletions}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 @2xl:border-l">
          {ordered.map((file) => (
            <div
              key={file.path}
              ref={(element) => {
                if (element) diffRefs.current.set(file.path, element)
                else diffRefs.current.delete(file.path)
              }}
              className="scroll-mt-4"
            >
              <DiffFileView file={file} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
