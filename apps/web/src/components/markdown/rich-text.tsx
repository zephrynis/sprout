import { type ComponentType, type ReactNode, Suspense, lazy } from 'react'
import type { DescriptionEditorProps } from './editor/description-editor'
import type RichTextEditor from './editor/rich-text-editor'
import type { RichTextProps } from './editor/rich-text-editor'
import styles from './rich-text.module.css'

export type { RichTextHandle } from './editor/rich-text-editor'

const Missing = ({ fallback }: { fallback?: ReactNode }) => (
  <>
    {fallback}
    <p role="alert" className={styles.loading}>
      The editor could not be loaded. Load the page again to write here.
    </p>
  </>
)

/** The editor is large, so that it comes apart from the pages. Load it ahead of when it is needed. */
const loadEditor = () => import('./editor/rich-text-editor')
const loadDescription = () => import('./editor/description-editor')
const Editor = lazy(() => loadEditor().catch(() => ({ default: Missing as typeof RichTextEditor })))
const Description = lazy<ComponentType<DescriptionEditorProps & { fallback: ReactNode }>>(() => loadDescription().catch(() => ({ default: Missing })))

export const preloadRichText = () => void Promise.all([loadEditor(), loadDescription()]).catch(() => {})

/** A field for text with formatting, pictures and videos. What goes in and comes out is Markdown. */
export function RichText({ className, placeholder, ...props }: RichTextProps) {
  return (
    <Suspense fallback={<p className={[styles.loading, className].filter(Boolean).join(' ')}>{!props.initial && placeholder}</p>}>
      <Editor {...props} placeholder={placeholder} className={className} />
    </Suspense>
  )
}

export function DescriptionEditor(props: DescriptionEditorProps & { fallback: ReactNode }) {
  return (
    <Suspense fallback={props.fallback}>
      <Description {...props} />
    </Suspense>
  )
}
