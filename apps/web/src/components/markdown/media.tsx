import { createContext, useState } from 'react'
import { type MediaFile, localFiles, readFileAddress } from './addresses'
import styles from './media.module.css'

/** False where whoever reads cannot open files, as on public pages. */
export const CanOpenFiles = createContext(true)

const TALLEST = 480

/** A picture or video, in the room it is going to need. */
export function MediaView({ src, alt, isVideo, size, address }: MediaFile & { src: string; alt: string; /** What stands for it when it is copied. */ address?: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className={styles.missing}>{alt || 'A file'} could not be loaded.</span>
  const style = size && { width: Math.min(size.width, (TALLEST * size.width) / size.height), aspectRatio: `${size.width} / ${size.height}` }
  const common = { src, className: styles.media, style: style ?? undefined, onError: () => setFailed(true), 'data-picture': address, 'data-alt': alt }
  return isVideo ? <video {...common} controls playsInline preload="metadata" aria-label={alt} /> : <img loading="lazy" {...common} alt={alt} draggable={false} />
}

/** One that was uploaded to an issue. */
export function FileMedia({ src, alt }: { src: string; alt: string }) {
  const [address] = src.split('#')
  return <MediaView {...readFileAddress(src)!} src={localFiles.get(address) ?? address} alt={alt} address={src} />
}
