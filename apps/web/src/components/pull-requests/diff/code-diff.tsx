import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from '@pierre/diffs'
import { FileDiff, WorkerPoolContextProvider } from '@pierre/diffs/react'
import DiffWorker from '@pierre/diffs/worker/worker.js?worker'
import { useMemo, useState, type ReactNode } from 'react'
import type { Side } from '@/lib/api/pull-requests'
import styles from './code-diff.module.css'

const THEME = { dark: 'pierre-dark', light: 'pierre-light' } as const
const POOL = { workerFactory: () => new DiffWorker() }
const HIGHLIGHTER = { theme: THEME }

/** Colours code in the background, so that scrolling a large diff stays smooth. */
export function HighlightingProvider({ children }: { children: ReactNode }) {
  return (
    <WorkerPoolContextProvider poolOptions={POOL} highlighterOptions={HIGHLIGHTER}>
      {children}
    </WorkerPoolContextProvider>
  )
}

export interface LineRange {
  side: Side
  line: number
  /** Set when it covers several lines. */
  startLine?: number
}

/** Something shown under a line. */
export interface LineNote {
  key: string
  side: Side
  line: number
  content: ReactNode
}

const toSide = (side: 'deletions' | 'additions' | undefined): Side => (side === 'deletions' ? 'old' : 'new')
const fromSide = (side: Side) => (side === 'old' ? 'deletions' : 'additions')

function toRange({ start, end, side, endSide }: SelectedLineRange): LineRange {
  const last = toSide(endSide ?? side)
  // Lines of two versions have no order between them, so only the one it ended on counts.
  if (endSide !== undefined && endSide !== side) return { side: last, line: end }
  const [first, final] = start <= end ? [start, end] : [end, start]
  return { side: last, line: final, ...(first === final ? {} : { startLine: first }) }
}

/** One file's changes, with highlighting, and places to put comments between the lines. */
export function CodeDiff({
  fileDiff,
  isSplit,
  notes,
  selected,
  onSelect,
  loadWhole,
}: {
  fileDiff: FileDiffMetadata
  isSplit: boolean
  notes: LineNote[]
  selected: LineRange | null
  /** Missing when nobody may comment. */
  onSelect?: (range: LineRange) => void
  /** Gets both whole versions, for showing more around a change. Missing where all of it is shown. */
  loadWhole?: () => Promise<{ old: string; new: string }>
}) {
  const [problem, setProblem] = useState(false)
  const canSelect = onSelect !== undefined
  const options = useMemo(
    () => ({
      theme: THEME,
      themeType: 'dark' as const,
      diffStyle: isSplit ? ('split' as const) : ('unified' as const),
      disableFileHeader: true,
      // A sign as well as a colour, for those who cannot tell the colours apart.
      diffIndicators: 'classic' as const,
      lineDiffType: 'word-alt' as const,
      hunkSeparators: 'line-info' as const,
      overflow: 'scroll' as const,
      enableLineSelection: canSelect,
      enableGutterUtility: canSelect,
      onLineSelectionEnd: (range: SelectedLineRange | null) => range && onSelect?.(toRange(range)),
      onGutterUtilityClick: (range: SelectedLineRange) => onSelect?.(toRange(range)),
      ...(loadWhole
        ? {
            loadDiffFiles: async (diff: FileDiffMetadata) => {
              try {
                const whole = await loadWhole()
                return {
                  oldFile: { name: diff.prevName ?? diff.name, contents: whole.old },
                  newFile: { name: diff.name, contents: whole.new },
                }
              } catch (error) {
                setProblem(true)
                throw error
              }
            },
          }
        : {}),
    }),
    [isSplit, canSelect, onSelect, loadWhole],
  )
  const annotations = useMemo(
    (): DiffLineAnnotation<LineNote>[] => notes.map((note) => ({ side: fromSide(note.side), lineNumber: note.line, metadata: note })),
    [notes],
  )
  const selectedLines = useMemo(
    () =>
      selected && {
        start: selected.startLine ?? selected.line,
        end: selected.line,
        side: fromSide(selected.side) as 'deletions' | 'additions',
        endSide: fromSide(selected.side) as 'deletions' | 'additions',
      },
    [selected],
  )
  return (
    <>
      {problem && <p className={styles.problem}>The rest of this file could not be loaded.</p>}
      <FileDiff<LineNote>
        className={styles.code}
        fileDiff={fileDiff}
        options={options}
        lineAnnotations={annotations}
        selectedLines={selectedLines}
        renderAnnotation={({ metadata }) => (
          <div key={metadata.key} className={styles.note}>
            {metadata.content}
          </div>
        )}
      />
    </>
  )
}
