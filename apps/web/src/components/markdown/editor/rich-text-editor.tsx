import { Editor, type JSONContent, isNodeEmpty } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorContent } from '@tiptap/react'
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Member } from '@/lib/api/client'
import { showNote } from '@/lib/toasts'
import markdownStyles from '../markdown.module.css'
import { INPUT_RULES, extensionsFor, isAllowedLink } from './extensions'
import { clipboardProps, pasteFromCode } from './clipboard'
import { readMarkdown, writeMarkdown } from './document'
import { FormatBar } from './format-bar'
import styles from './rich-text.module.css'
import { SuggestionMenu } from './suggestion-menu'
import { addressOf, isMediaFile, isUpload, startUpload, uploads, withAddresses } from './uploads'

export interface RichTextHandle {
  /** What was written, without files that are still on their way. This goes on working once the editor is gone, and so does `uploaded`. */
  markdown: () => string
  isEmpty: () => boolean
  /** Makes the text another one. The cursor stays with the words it is at. */
  replace: (markdown: string, options?: { canBeUndone?: boolean }) => void
  /** Starts anew, also for undo. */
  clear: () => void
  /** Puts something before what is there. */
  prepend: (markdown: string) => void
  append: (markdown: string) => void
  focus: () => void
  addFiles: (files: File[]) => void
  hasUploads: () => boolean
  /** Whether there are files in it that could not be uploaded. */
  hasFailures: () => boolean
  /** Whether the menu for a name or command is open. */
  isPicking: () => boolean
  /** Waits for the files that are still on their way. Answers with what shows just these, or with nothing. */
  arrivals: () => Promise<string>
  /** Waits for all files. Answers whether each of them got there. */
  uploaded: () => Promise<boolean>
}

export interface RichTextProps {
  ref?: Ref<RichTextHandle>
  /** For screen readers. */
  label: string
  placeholder: string
  /** Markdown to start with. */
  initial?: string
  autoFocus?: boolean
  /** Who can be mentioned. */
  members?: Member[]
  /** The issue that keeps the files, which does not have to exist yet. Without one there can be none. */
  issueId?: string
  /** Takes what is neither a picture nor a video. Otherwise the text links to it. */
  onOtherFiles?: (files: File[]) => void
  onChange?: () => void
  onBlur?: () => void
  className?: string
}

const NOBODY: Member[] = []

/** Puts files on lines of their own after the one with the cursor, or within a table into the cell. */
function insertFiles(editor: Editor, files: { src: string; alt: string }[], at?: number) {
  const { state } = editor
  const { schema, tr } = state
  const $at = at === undefined ? state.selection.$to : state.doc.resolve(at)
  const pictures = files.map((attrs) => schema.nodes.image.create(attrs))
  const { parent, depth } = $at
  if (depth > 1 && ['tableCell', 'tableHeader'].includes($at.node(depth - 1).type.name)) tr.insert($at.pos, pictures)
  else {
    const lines = [...pictures.map((picture) => schema.nodes.paragraph.create(null, picture)), schema.nodes.paragraph.create()]
    const isBlank = parent.type.name === 'paragraph' && parent.content.size === 0
    const from = depth === 0 ? $at.pos : isBlank ? $at.before() : $at.after()
    tr.replaceWith(from, isBlank ? $at.after() : from, lines)
    const end = from + lines.reduce((size, line) => size + line.nodeSize, 0) - 1
    tr.setSelection(TextSelection.create(tr.doc, end))
  }
  editor.view.dispatch(tr.scrollIntoView())
}

/** Text that is edited as it is going to look. In and out goes Markdown. */
export default function RichTextEditor(props: RichTextProps) {
  const { ref, members = NOBODY, issueId } = props
  const [editor, setEditor] = useState<Editor | null>(null)
  const [isLinking, setLinking] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const jobs = useRef(new Set<Promise<boolean>>())
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })

  function track(to: Editor, done: Promise<boolean>) {
    const job: Promise<boolean> = done
      .catch(() => false)
      .finally(() => {
        jobs.current.delete(job)
        if (!to.isDestroyed) latest.current.onChange?.()
      })
    jobs.current.add(job)
    latest.current.onChange?.()
  }

  function addFiles(to: Editor, files: File[], at?: number) {
    const { issueId, onOtherFiles } = latest.current
    if (files.length === 0) return false
    if (!issueId) {
      showNote('Files can only be added to issues and their comments.')
      return true
    }
    const others = onOtherFiles ? files.filter((file) => !isMediaFile(file)) : []
    if (others.length > 0) onOtherFiles!(others)
    const shown = files.filter((file) => !others.includes(file))
    if (shown.length === 0) return true
    const started = shown.flatMap((file) => {
      const upload = startUpload(issueId, file, { isOpen: () => !to.isDestroyed, track: (done) => track(to, done) })
      return upload ? [{ ...upload, alt: file.name }] : []
    })
    for (const { done } of started) track(to, done)
    if (started.length > 0) insertFiles(to, started, at)
    return true
  }

  /** What handles and effects find before this is drawn with it. */
  const made = useRef<Editor>(null)
  useLayoutEffect(() => {
    const { label, placeholder, initial = '', autoFocus, className } = latest.current
    const { paste: pasteText, ...clipboard } = clipboardProps()
    const editor: Editor = new Editor({
      extensions: extensionsFor({
        placeholder,
        members: () => latest.current.members ?? NOBODY,
        link() {
          // Otherwise the key is for the command menu, as everywhere.
          if (editor.state.selection.empty && !editor.isActive('link')) return false
          setLinking(true)
          return true
        },
        attach() {
          picker.current?.click()
          return true
        },
      }),
      content: readMarkdown(initial),
      enableInputRules: INPUT_RULES,
      // What is pasted has been read as Markdown already.
      enablePasteRules: false,
      autofocus: autoFocus ? 'end' : false,
      onUpdate: () => latest.current.onChange?.(),
      onBlur: () => latest.current.onBlur?.(),
      editorProps: {
        attributes: { class: [markdownStyles.markdown, styles.text, className].filter(Boolean).join(' '), role: 'textbox', 'aria-multiline': 'true', 'aria-label': label },
        ...clipboard,
        handlePaste(view, { clipboardData }, slice) {
          if (pasteText(view, slice) || (clipboardData && pasteFromCode(view, clipboardData))) return true
          // Spreadsheets add a picture of what was copied to its text. With a file there can be its name.
          if (!clipboardData || (clipboardData.getData('text/html') && clipboardData.getData('text/plain'))) return false
          return addFiles(editor, Array.from(clipboardData.files))
        },
        handleDrop(view, event, _slice, isMoved) {
          const files = Array.from(event.dataTransfer?.files ?? [])
          if (isMoved || files.length === 0) return false
          event.preventDefault()
          return addFiles(editor, files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
        },
        handleClick(_view, _position, { target, button, shiftKey }) {
          const link = target instanceof Element && button === 0 && !shiftKey ? target.closest('a') : null
          if (!link || link.closest('[contenteditable="false"]') || !isAllowedLink(link.getAttribute('href') ?? '')) return false
          window.open(link.href, '_blank', 'noopener,noreferrer')
          return true
        },
      },
    })
    made.current = editor
    setEditor(editor)
    return () => editor.destroy()
  }, [])

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta('members', true).setMeta('addToHistory', false))
  }, [editor, members])

  useImperativeHandle(ref, () => ({
    markdown: () => writeMarkdown(withAddresses(made.current!.getJSON())),
    isEmpty: () => isNodeEmpty(made.current!.state.doc, { ignoreWhitespace: true }),
    replace(text, { canBeUndone = false } = {}) {
      const { view, state, schema } = made.current!
      const next = schema.nodeFromJSON(readMarkdown(text))
      const start = state.doc.content.findDiffStart(next.content)
      if (start === null) return
      const end = state.doc.content.findDiffEnd(next.content)!
      // The same letters can be both before and after what has changed.
      const overlap = Math.max(0, start - Math.min(end.a, end.b))
      const tr = state.tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap))
      if (!tr.doc.eq(next)) tr.replaceWith(0, tr.doc.content.size, next.content)
      // As a step of its own, apart from what was typed just before.
      view.dispatch((canBeUndone ? closeHistory(tr) : tr.setMeta('addToHistory', false)).setMeta('preventUpdate', true))
    },
    clear() {
      const { view, state, schema } = made.current!
      view.updateState(EditorState.create({ schema, plugins: state.plugins }))
      // Which the menus hear of.
      view.dispatch(view.state.tr)
    },
    prepend(text) {
      const editor = made.current!
      if (!this.isEmpty()) return void editor.commands.insertContentAt(0, readMarkdown(text).content!, { updateSelection: false })
      this.replace(text)
      editor.commands.setTextSelection(editor.state.doc.content.size)
    },
    append(text) {
      const { commands, state } = made.current!
      commands.insertContentAt(state.doc.content.size, readMarkdown(text).content!, { updateSelection: false })
    },
    focus() {
      const { view, commands, state } = made.current!
      commands.setTextSelection(state.doc.content.size)
      // At once, unlike the command for it: the next key is meant for the text already.
      view.focus()
    },
    addFiles: (files) => void addFiles(made.current!, files),
    hasUploads: () => jobs.current.size > 0,
    hasFailures() {
      let hasFailed = false
      made.current!.state.doc.descendants(({ attrs }) => void (hasFailed ||= Boolean(uploads.get().get(attrs.src)?.hasFailed)))
      return hasFailed
    },
    isPicking: () => made.current!.view.dom.hasAttribute('aria-activedescendant'),
    async arrivals() {
      if (!this.hasUploads()) return ''
      const waiting: JSONContent[] = []
      made.current!.state.doc.descendants((node) => {
        const { src } = node.attrs
        if (node.type.name === 'image' && isUpload(src) && addressOf(src) === null) waiting.push({ type: 'paragraph', content: [node.toJSON()] })
      })
      await this.uploaded()
      return writeMarkdown(withAddresses({ type: 'doc', content: waiting }))
    },
    async uploaded() {
      let haveAll = true
      while (jobs.current.size > 0) haveAll = (await Promise.all(jobs.current)).every(Boolean) && haveAll
      return haveAll
    },
  }))

  if (!editor) return null
  return (
    <>
      <EditorContent editor={editor} className={styles.root} />
      <SuggestionMenu editor={editor} members={members} onAttach={issueId ? () => picker.current?.click() : undefined} />
      <FormatBar editor={editor} isLinking={isLinking} onLinkingChange={setLinking} />
      {issueId && (
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          onChange={(event) => {
            addFiles(editor, Array.from(event.target.files ?? []))
            // Picking the same file again must still fire a change.
            event.target.value = ''
          }}
        />
      )}
    </>
  )
}
