import { ArrowUpRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import { type NodeViewProps, NodeViewWrapper } from '@tiptap/react'
import { Icon } from '@/components/ui/lib/icons'
import { useStore } from '@/lib/store'
import { readFileAddress } from '../addresses'
import { FileMedia, MediaView } from '../media'
import styles from './rich-text.module.css'
import { uploads } from './uploads'

/** A picture, video or other file within the text. Pictures from elsewhere are only named: loading one would tell its server who is reading. */
export function ImageView({ node, selected }: NodeViewProps) {
  const { src, alt } = node.attrs as { src: string; alt: string }
  const upload = useStore(uploads, (all) => all.get(src))
  const address = upload ? upload.address : src
  const isOwn = !upload && readFileAddress(src) !== null
  const isMedia = isOwn || Boolean(upload?.media)

  let content
  if (upload?.hasFailed) content = (
      <span className={styles.file}>
        {upload.name} could not be uploaded
        {upload.retry && (
          <button type="button" className={styles.retry} onClick={upload.retry}>
            Try again
          </button>
        )}
      </span>
    )
  else if (upload?.media) content = <MediaView {...upload.media} src={upload.preview} alt={alt} />
  else if (isOwn) content = <FileMedia src={src} alt={alt} />
  else {
    content = (
      <span className={styles.file}>
        {upload && <Icon icon={File01Icon} size={14} />}
        {upload ? upload.name : `Image: ${alt || 'no description'}`}
      </span>
    )
  }
  return (
    <NodeViewWrapper as="span" className={styles.image} data-media={isMedia || undefined} data-selected={selected || undefined} data-uploading={(upload && !upload.address && !upload.hasFailed) || undefined}>
      {content}
      {upload && !upload.address && !upload.hasFailed && (
        <span role="status" className={styles.uploading}>
          Uploading…
        </span>
      )}
      {isMedia && address && (
        <a href={address.split('#')[0]} target="_blank" rel="noopener" className={styles.open} aria-label={`Open ${alt || 'the file'} by itself`} contentEditable={false}>
          <Icon icon={ArrowUpRight01Icon} size={16} />
        </a>
      )}
    </NodeViewWrapper>
  )
}
