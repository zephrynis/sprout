import {
  IconBrandGithubFilled,
  IconCheck,
  IconChevronRight,
  IconDots,
  IconGitBranch,
  IconLink,
  IconMailFilled,
  IconTagFilled,
  IconTrashFilled,
} from '@tabler/icons-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PULL_REQUEST_LABELS, type PullRequest } from '@/lib/inbox-data'

/** Copies text and reports `copied` for a moment, so a button can confirm it worked. */
function useCopy() {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeout)
  }, [copied])

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard access can be denied (e.g. an insecure origin); leave the button unchanged.
    }
  }

  return { copied, copy }
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          className="text-muted-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export interface PullRequestHeaderProps {
  pullRequest: PullRequest
  onLabelsChange: (labels: string[]) => void
  onMarkUnread: () => void
  onDelete: () => void
}

/** Contents of the detail pane's top bar when the open notification is about a pull request. */
export function PullRequestHeader({
  pullRequest,
  onLabelsChange,
  onMarkUnread,
  onDelete,
}: PullRequestHeaderProps) {
  const url = useCopy()

  function toggleLabel(label: string, on: boolean) {
    onLabelsChange(
      on ? [...pullRequest.labels, label] : pullRequest.labels.filter((other) => other !== label),
    )
  }

  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        {pullRequest.linkedIssue && (
          <>
            <span className="shrink-0 text-muted-foreground" title={pullRequest.linkedIssue.title}>
              {pullRequest.linkedIssue.key}
            </span>
            <IconChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </>
        )}
        <span className="truncate font-medium">{pullRequest.title}</span>
        <span className="ml-1 flex shrink-0 gap-1.5 text-xs tabular-nums">
          <span className="text-emerald-400">
            +{pullRequest.additions}
            <span className="sr-only"> lines added</span>
          </span>
          <span className="text-red-400">
            −{pullRequest.deletions}
            <span className="sr-only"> lines removed</span>
          </span>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Pull request actions"
              className="shrink-0 text-muted-foreground"
            >
              <IconDots />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            <DropdownMenuItem asChild>
              <a href={pullRequest.url} target="_blank" rel="noreferrer">
                <IconBrandGithubFilled />
                Open in GitHub
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigator.clipboard?.writeText(pullRequest.sourceBranch)}>
              <IconGitBranch />
              Copy branch name
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <IconTagFilled />
                Labels
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-44">
                {PULL_REQUEST_LABELS.map((label) => (
                  <DropdownMenuCheckboxItem
                    key={label}
                    checked={pullRequest.labels.includes(label)}
                    onCheckedChange={(checked) => toggleLabel(label, checked)}
                    // Keep the menu open so several labels can be toggled in one go.
                    onSelect={(event) => event.preventDefault()}
                  >
                    {label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onMarkUnread}>
              <IconMailFilled />
              Mark as unread
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <span className="mr-1.5 text-muted-foreground max-lg:hidden">
          {pullRequest.repo} #{pullRequest.number}
        </span>
        <IconAction
          label={url.copied ? 'Copied' : 'Copy pull request URL'}
          onClick={() => url.copy(pullRequest.url)}
        >
          {url.copied ? <IconCheck /> : <IconLink />}
        </IconAction>
        <IconAction label="Delete notification" onClick={onDelete}>
          <IconTrashFilled />
        </IconAction>
      </div>
    </>
  )
}
