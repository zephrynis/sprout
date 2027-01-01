import { useRouter } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { type Member, NotFoundError } from '@/lib/api/client'
import { unsavedTexts } from '@/lib/has-draft'
import { useViewer } from '@/lib/session'
import { readIssue } from '@/lib/sync'
import { showFailure } from '@/lib/toasts'
import styles from './description-editor.module.css'
import RichTextEditor, { type RichTextHandle } from './rich-text-editor'

const PAUSE = 1500

/** What an editor can still do for one of the same text whose page was left before it was done. */
interface Successor {
  /** Takes what could not be saved. Answers whether it did. */
  recover: (text: string) => boolean
  /** Takes files that arrived late. */
  append: (added: string) => void
}
const openEditors = new Map<string, Successor>()

export interface DescriptionEditorProps {
  /** Id of the issue or project. */
  about: string
  value: string
  /** `replaces`: what it was written on. An issue refuses it if that is not what is saved any more. */
  onSave: (value: string, replaces: string) => Promise<unknown>
  maxLength: number
  members?: Member[]
  issueId?: string
}

/** A description that is always open to be changed. It is saved after a pause, and when someone leaves it. */
export default function DescriptionEditor({ about, value, onSave, maxLength, members, issueId }: DescriptionEditorProps) {
  const key = `${useViewer()} ${about}`
  const { history } = useRouter()
  const [address] = useState(() => history.location.href)
  const [left] = useState(() => unsavedTexts.get(key))
  const editor = useRef<RichTextHandle>(null)
  /** What is saved for certain, what was sent last, and the Markdown of the editor by then. */
  const saved = useRef(left?.replaces ?? value)
  const sent = useRef('')
  const written = useRef<string>(undefined)
  const lastSave = useRef(0)
  const saving = useRef(0)
  const [savedCount, setSavedCount] = useState(0)
  const timer = useRef<number>(undefined)
  const kept = useRef<typeof left>(undefined)
  const [isUnsaved, setUnsaved] = useState(left !== undefined)
  const [problem, setProblem] = useState<'failed' | 'changed' | 'long' | null>(left ? (left.replaces === value ? 'failed' : 'changed') : null)

  const isChanged = () => editor.current!.markdown() !== written.current || editor.current!.hasUploads()

  /** Not what another editor has left here since. */
  function forgetLeft() {
    if (unsavedTexts.get(key) === left) unsavedTexts.delete(key)
  }

  /** For when this page is gone. */
  function keep(text: string) {
    if (unsavedTexts.get(key)?.text === text || openEditors.get(key)?.recover(text)) return
    kept.current = { text, replaces: saved.current }
    unsavedTexts.set(key, kept.current)
    showFailure('A description that you wrote is not saved yet.', { label: 'Open', run: () => history.push(address) })
  }

  async function save({ replacesTheirs = false } = {}) {
    window.clearTimeout(timer.current)
    const handle = editor.current
    if (!handle) return
    if (problem === 'changed' && !replacesTheirs) return isChanged() ? undefined : take(value)
    const text = handle.markdown()
    if (text === written.current) {
      setProblem(null)
      return setUnsaved(handle.hasUploads())
    }
    if (text.length > maxLength) return setProblem('long')
    written.current = text
    // Leaving is safe while this is under way, but not if it has gone wrong before.
    const hasFailed = problem === 'failed'
    if (!hasFailed) {
      setProblem(null)
      setUnsaved(handle.hasUploads())
    }
    const replaces = saving.current > 0 ? sent.current : saved.current
    sent.current = text
    const id = ++lastSave.current
    saving.current++
    try {
      await onSave(text, replaces)
      saved.current = text
      forgetLeft()
      if (hasFailed) {
        setProblem(null)
        setUnsaved(Boolean(editor.current && isChanged()))
      }
    } catch (error) {
      // Otherwise a newer one is on its way, with all that this one had.
      if (id === lastSave.current) {
        written.current = undefined
        setUnsaved(true)
        setProblem('failed')
        // Without an issue there is nothing left to save it to.
        if (!editor.current && !(error instanceof NotFoundError)) keep(text)
      }
    }
    saving.current--
    setSavedCount((count) => count + 1)
  }

  async function leave() {
    const handle = editor.current
    if (!handle) return
    const arriving = handle.arrivals()
    if (problem === 'changed' || handle.markdown().length > maxLength) {
      if (isChanged()) keep(handle.markdown())
    } else await save()
    const added = await arriving
    if (!added || !issueId) return
    // By now this can be open again, or was, and has another text.
    const successor = openEditors.get(key)
    if (successor) return successor.append(added)
    const waiting = unsavedTexts.get(key)
    if (waiting) {
      const text = waiting === kept.current ? handle.markdown() : `${waiting.text}\n\n${added}`
      return void unsavedTexts.set(key, { ...waiting, text })
    }
    // By now someone else can have gone on writing.
    const now = await readIssue(issueId, { withDescription: true }).catch(() => null)
    if (!now) return
    const text = now.description === saved.current ? handle.markdown() : `${now.description}\n\n${added}`.trimStart()
    await onSave(text, now.description).catch(() => keep(text))
  }

  const latestSave = useRef(save)
  const latestLeave = useRef(leave)
  useEffect(() => {
    latestSave.current = save
    latestLeave.current = leave
  })
  // While the editor is still there.
  useLayoutEffect(() => {
    if (!left) written.current = editor.current!.markdown()
    return () => void latestLeave.current()
  }, [left])

  useEffect(() => {
    const successor: Successor = {
      recover(text) {
        if (isChanged()) return false
        editor.current!.replace(text)
        written.current = undefined
        setUnsaved(true)
        setProblem('failed')
        return true
      },
      append: (added) => editor.current!.append(added),
    }
    openEditors.set(key, successor)
    return () => {
      if (openEditors.get(key) === successor) openEditors.delete(key)
    }
  }, [key])

  // Someone else has changed it, or it was undone.
  useEffect(() => {
    if (saving.current > 0) return
    if (value === saved.current) {
      // Whoever changed it has taken that back.
      if (problem === 'changed') {
        setProblem(null)
        saveAfterPause()
      }
      return
    }
    // It was saved after all, only the answer got lost.
    if (value === editor.current!.markdown()) return settle(value)
    if (isChanged()) setProblem('changed')
    else take(value)
  }, [value, savedCount])

  function take(theirs: string, options?: { canBeUndone: boolean }) {
    editor.current!.replace(theirs, options)
    settle(theirs)
  }

  function settle(now: string) {
    saved.current = now
    written.current = editor.current!.markdown()
    forgetLeft()
    setProblem(null)
    setUnsaved(editor.current!.hasUploads())
  }

  function keepMine() {
    saved.current = value
    written.current = undefined
    void save({ replacesTheirs: true })
  }

  /** Not in the middle of a name, which could be that of someone else until it is complete. */
  function saveAfterPause(patience = 4) {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => (patience > 0 && editor.current?.isPicking() ? saveAfterPause(patience - 1) : void latestSave.current()), PAUSE)
  }

  return (
    <form
      data-changed={isUnsaved}
      className={styles.description}
      onSubmit={(event) => event.preventDefault()}
      onKeyDownCapture={(event) => {
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
        event.preventDefault()
        ;(event.target as HTMLElement).blur()
      }}
    >
      <RichTextEditor
        ref={editor}
        label="Description"
        placeholder="Add a description…"
        initial={left?.text ?? value}
        members={members}
        issueId={issueId}
        onChange={() => {
          setUnsaved(true)
          saveAfterPause()
        }}
        onBlur={() => void save()}
      />
      {problem && (
        <div role="alert" className={styles.problem}>
          {problem === 'long' && `This is too long to be saved. A description can have up to ${maxLength.toLocaleString()} characters.`}
          {problem === 'failed' && (
            <>
              What you wrote is not saved.
              <Button type="button" variant="secondary" size="sm" onClick={() => void save()}>
                Try again
              </Button>
            </>
          )}
          {problem === 'changed' && (
            <>
              Someone else has changed this while you were writing.
              <Button type="button" variant="secondary" size="sm" onClick={keepMine}>
                Keep mine
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => take(value, { canBeUndone: true })}>
                Use theirs
              </Button>
            </>
          )}
        </div>
      )}
    </form>
  )
}
