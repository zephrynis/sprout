import { AlertCircleIcon, CheckmarkCircle02Icon, File01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import SegmentedControl from '@/components/ui/segmented-control/segmented-control'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { messageOf } from '@/lib/api/client'
import { type ChangedFile, type FileCategory, type PullRequest, type PullThread, conversationQuery, filesQuery, useSetReviewed } from '@/lib/api/pull-requests'
import { PickDialog } from '../pick-dialog'
import type { useReviewDraft } from '../review-draft'
import type { PullActions } from '../use-pull'
import { HighlightingProvider } from './code-diff'
import styles from './diff-tab.module.css'
import { FileSection } from './file-section'

const CATEGORIES: { value: FileCategory; label: string }[] = [
  { value: 'implementation', label: 'Implementation' },
  { value: 'tests', label: 'Tests' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'configuration', label: 'Configuration' },
  { value: 'generated', label: 'Generated' },
]
/** Files with more changed lines than this start folded. */
const LARGE = 1500
/** Two columns of code need at least this much room. */
const SPLIT_FROM = 760
const VIEW_KEY = 'sprout.diff.view'

const sectionOf = (scroller: HTMLElement | null, path: string) => scroller?.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`)
const startsOpen = (file: ChangedFile) => !file.reviewed && file.category !== 'generated' && file.additions + file.deletions <= LARGE
const NO_THREADS: PullThread[] = []

/** Everything a pull request changes, file by file, sorted by what the files are for. */
export function DiffTab({
  pull,
  actions,
  review,
  openFile,
}: {
  pull: PullRequest
  actions: PullActions
  review: ReturnType<typeof useReviewDraft>
  openFile?: string
}) {
  const files = useQuery(filesQuery(pull.id))
  const conversation = useQuery(conversationQuery(pull.id))
  const setReviewed = useSetReviewed(pull.id)
  const [view, setView] = useState(() => (window.localStorage.getItem(VIEW_KEY) === 'split' ? 'split' : 'unified'))
  const [hidesReviewed, setHidesReviewed] = useState(false)
  const [filter, setFilter] = useState('')
  const [isGoing, setIsGoing] = useState(false)
  /** Folded or unfolded by hand; otherwise what `startsOpen` says. */
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [current, setCurrent] = useState<string | null>(null)
  const [width, setWidth] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const { setSeenSha } = actions

  // The changes on screen are what a review or a merge from here is about.
  const headSha = files.data?.headSha
  useEffect(() => {
    if (headSha) setSeenSha(headSha)
  }, [headSha, setSeenSha])

  useEffect(() => {
    const node = scroller.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(node)
    return () => observer.disconnect()
  }, [files.isSuccess])

  const sorted = useMemo(() => {
    const rank = Object.fromEntries(CATEGORIES.map(({ value }, index) => [value, index]))
    return [...(files.data?.files ?? [])].sort((a, b) => rank[a.category] - rank[b.category] || a.path.localeCompare(b.path))
  }, [files.data])
  const shown = hidesReviewed ? sorted.filter((file) => !file.reviewed) : sorted
  const listed = shown.filter((file) => file.path.toLowerCase().includes(filter.trim().toLowerCase()))
  const threadsByPath = useMemo(() => {
    const byPath = new Map<string, PullThread[]>()
    for (const thread of conversation.data?.threads ?? []) byPath.set(thread.path, [...(byPath.get(thread.path) ?? []), thread])
    return byPath
  }, [conversation.data])
  const reviewedCount = sorted.filter((file) => file.reviewed).length
  const isOpen = (file: ChangedFile) => toggled.get(file.path) ?? startsOpen(file)

  /** Where to stay while files above are still being drawn, which changes their height. */
  const pinned = useRef<string | null>(null)
  const goTo = useCallback((path: string) => {
    setToggled((before) => new Map(before).set(path, true))
    setCurrent(path)
    pinned.current = path
    sectionOf(scroller.current, path)?.scrollIntoView({ block: 'start' })
  }, [])
  useEffect(() => {
    const [node, content] = [scroller.current, scroller.current?.firstElementChild]
    if (!node || !content) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) sectionOf(node, pinned.current)?.scrollIntoView({ block: 'start' })
    })
    observer.observe(content)
    // From here on the reader decides.
    const release = () => (pinned.current = null)
    const signs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    for (const sign of signs) node.addEventListener(sign, release, { passive: true })
    return () => {
      observer.disconnect()
      for (const sign of signs) node.removeEventListener(sign, release)
    }
  }, [files.isSuccess])
  const toggle = useCallback(
    (path: string) => {
      const file = sorted.find((one) => one.path === path)
      if (file) setToggled((before) => new Map(before).set(path, !(before.get(path) ?? startsOpen(file))))
    },
    [sorted],
  )
  const { mutate: saveReviewed } = setReviewed
  const mark = useCallback(
    (file: ChangedFile, reviewed: boolean) => {
      saveReviewed({ file, reviewed })
      setToggled((before) => new Map(before).set(file.path, !reviewed))
    },
    [saveReviewed],
  )

  // Coming from a thread on the overview.
  const arrivedAt = useRef<string | null>(null)
  useEffect(() => {
    if (!openFile || !files.isSuccess || arrivedAt.current === openFile) return
    arrivedAt.current = openFile
    goTo(openFile)
  }, [openFile, files.isSuccess, goTo])

  /** The file at the top of the view. */
  function onScroll() {
    const node = scroller.current
    if (!node) return
    const top = node.getBoundingClientRect().top + 8
    let at: string | null = null
    for (const section of node.querySelectorAll<HTMLElement>('[data-file]')) {
      if (section.getBoundingClientRect().top > top) break
      at = section.dataset.file ?? null
    }
    setCurrent(at ?? shown[0]?.path ?? null)
  }

  function changeView(next: string) {
    setView(next)
    window.localStorage.setItem(VIEW_KEY, next)
  }

  const keys = useRef<(key: string) => boolean>(() => false)
  function press(key: string) {
    const index = shown.findIndex((file) => file.path === current)
    const file = shown[index]
    if (key === ']') {
      if (shown[index + 1]) goTo(shown[index + 1].path)
    } else if (key === '[') {
      if (shown[index - 1]) goTo(shown[index - 1].path)
    } else if (key === 't') setIsGoing(true)
    else if (key === 's') changeView(view === 'split' ? 'unified' : 'split')
    else if (key === 'e') {
      if (file) mark(file, !file.reviewed)
    } else return false
    return true
  }
  // The listener below stays the same, and always calls the latest version.
  useEffect(() => {
    keys.current = press
  })
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      // Events from inside the code viewer name its outer element, so look at where they really began.
      const target = event.composedPath()[0]
      if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="dialog"]')) return
      if (document.querySelector('[role="dialog"]')) return
      if (keys.current(event.key)) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (files.isPending) return <p className={styles.message}>Loading the changes…</p>
  if (files.isError) {
    return (
      <EmptyState
        className={styles.state}
        icon={<Icon icon={AlertCircleIcon} size={20} />}
        title="The changes could not be loaded"
        description={messageOf(files.error, files.error.message)}
        action={
          <Button size="sm" variant="secondary" onClick={() => void files.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }

  const canSplit = width >= SPLIT_FROM
  return (
    <HighlightingProvider>
      <div className={styles.toolbar}>
        <span className={styles.progress} role="status">
          {reviewedCount} of {sorted.length} reviewed
          <span className={styles.meter} aria-hidden="true">
            <span style={{ width: `${sorted.length === 0 ? 0 : (reviewedCount / sorted.length) * 100}%` }} />
          </span>
        </span>
        <label className={styles.hide}>
          <Checkbox aria-label="Hide reviewed files" checked={hidesReviewed} onCheckedChange={(on) => setHidesReviewed(on === true)} />
          <span>Hide reviewed</span>
        </label>
        <span className={styles.spacer} />
        <Tooltip content="Go to file (T). Next and previous: ] and [. Reviewed: E.">
          <button type="button" className={styles.go} onClick={() => setIsGoing(true)}>
            <Icon icon={Search01Icon} size={16} />
            <span>Go to file</span>
          </button>
        </Tooltip>
        {canSplit && (
          <SegmentedControl
            label="Layout (S)"
            value={view}
            onValueChange={changeView}
            options={[
              { value: 'unified', label: 'Unified' },
              { value: 'split', label: 'Split' },
            ]}
          />
        )}
      </div>
      <div className={styles.columns}>
        <nav className={styles.tree} aria-label="Changed files">
          <input
            type="search"
            className={styles.filter}
            placeholder="Filter files"
            aria-label="Filter files"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {CATEGORIES.map(({ value, label }) => {
            const group = listed.filter((file) => file.category === value)
            if (group.length === 0) return null
            return (
              <section key={value}>
                <h2>
                  {label} <span>{group.length}</span>
                </h2>
                <ul>
                  {group.map((file) => {
                    const slash = file.path.lastIndexOf('/') + 1
                    return (
                      <li key={file.path}>
                        <button
                          type="button"
                          title={file.path}
                          aria-current={file.path === current || undefined}
                          data-reviewed={file.reviewed || undefined}
                          onClick={() => goTo(file.path)}
                        >
                          <span className={styles.treeName}>
                            <span>{file.path.slice(slash)}</span>
                            <span className={styles.treeFolder}>{file.path.slice(0, Math.max(0, slash - 1))}</span>
                          </span>
                          {file.reviewed ? (
                            <Icon icon={CheckmarkCircle02Icon} size={14} className={styles.treeDone} />
                          ) : (
                            <span className={styles.counts}>
                              <span data-sign="+">+{file.additions}</span>
                              <span data-sign="-">−{file.deletions}</span>
                            </span>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
          {listed.length === 0 && <p className={styles.message}>No files match.</p>}
        </nav>
        <div ref={scroller} data-diff-scroller="" className={styles.files} onScroll={onScroll}>
          <div>
          {files.data.truncated && (
            <p className={styles.partial}>This changes more files than Sprout shows. Only the first {sorted.length} are here.</p>
          )}
          {shown.map((file) => (
            <FileSection
              key={file.path}
              file={file}
              pull={pull}
              headSha={files.data.headSha}
              threads={threadsByPath.get(file.path) ?? NO_THREADS}
              actions={actions}
              review={review}
              isSplit={canSplit && view === 'split'}
              isOpen={isOpen(file)}
              onToggle={toggle}
              onReviewed={mark}
            />
          ))}
          {shown.length === 0 && (
            <EmptyState
              className={styles.state}
              icon={<Icon icon={sorted.length === 0 ? File01Icon : CheckmarkCircle02Icon} size={20} />}
              title={sorted.length === 0 ? 'No changes' : 'You have reviewed every file'}
              description={sorted.length === 0 ? 'The two branches do not differ.' : 'Show them again, or finish your review.'}
              action={
                sorted.length === 0 ? undefined : (
                  <Button size="sm" variant="secondary" onClick={() => setHidesReviewed(false)}>
                    Show reviewed files
                  </Button>
                )
              }
            />
          )}
          </div>
        </div>
      </div>
      <PickDialog
        open={isGoing}
        onClose={() => setIsGoing(false)}
        title="Go to file"
        description="Files changed in this pull request."
        placeholder="Search files"
        items={shown.map((file) => ({ id: file.path, name: '', title: file.path, icon: <Icon icon={File01Icon} size={16} /> }))}
        onPick={(path) => {
          setIsGoing(false)
          goTo(path)
        }}
      />
    </HighlightingProvider>
  )
}
