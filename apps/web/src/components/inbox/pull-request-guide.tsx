import type { DiffFile, PullRequest } from '@/lib/inbox-data'
import { DiffFileView } from './pull-request-diff'

interface Section {
  title: string
  body?: string
  files: DiffFile[]
}

/**
 * A walkthrough of the pull request: its changes split into steps, in suggested reading order.
 * Each step is a row: its text and related files on the left, as tall as its diffs on the right.
 */
export function PullRequestGuide({ pullRequest }: { pullRequest: PullRequest }) {
  const sections: Section[] = pullRequest.guide.map((step) => ({
    title: step.title,
    body: step.body,
    files: step.files.flatMap(
      (path) => pullRequest.files.find((file) => file.path === path) ?? [],
    ),
  }))
  // Files no step mentions still belong in the walkthrough, so they get a closing section.
  const covered = new Set(pullRequest.guide.flatMap((step) => step.files))
  const uncovered = pullRequest.files.filter((file) => !covered.has(file.path))
  if (sections.length > 0 && uncovered.length > 0) {
    sections.push({ title: 'Other changes', files: uncovered })
  }

  if (sections.length === 0) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        There is no guide for this pull request.
      </p>
    )
  }

  return (
    // A container query, so the columns stack when the detail pane itself is narrow.
    <div className="@container">
      <ol className="flex flex-col gap-6 p-4">
        {sections.map((section, index) => (
          <li
            key={section.title}
            className="grid gap-4 @2xl:grid-cols-[20rem_minmax(0,1fr)] @4xl:grid-cols-[24rem_minmax(0,1fr)]"
          >
            {/* Stretches to the row's height, which gives the sticky text below room to travel. */}
            <div className="py-3 pr-3">
              {/* Sticky, so the explanation stays in view while a tall diff scrolls past. */}
              <div className="sticky top-3 flex gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums"
                >
                  {index + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <h3 className="text-sm leading-6 font-medium">{section.title}</h3>
                  {section.body && (
                    <p className="text-sm leading-relaxed text-muted-foreground">{section.body}</p>
                  )}
                  <ul className="flex flex-col gap-1 font-mono text-xs">
                    {section.files.map((file) => (
                      <li key={file.path} className="flex items-center gap-2">
                        {/* Show the end of long paths, since the file name matters most. */}
                        <span className="truncate [direction:rtl]" title={file.path}>
                          <bdi>{file.path}</bdi>
                        </span>
                        <span className="ml-auto flex shrink-0 gap-1 tabular-nums">
                          <span className="text-emerald-400">+{file.additions}</span>
                          <span className="text-red-400">−{file.deletions}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              {section.files.map((file) => (
                <DiffFileView key={file.path} file={file} />
              ))}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}
