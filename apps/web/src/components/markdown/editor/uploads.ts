/** Files on their way from an editor to an issue. The editor shows them at once, under an address of their own. */
import type { JSONContent } from '@tiptap/core'
import { MAX_ATTACHMENT_BYTES, messageOf, request, uploadFile } from '@/lib/api/client'
import { uploading } from '@/lib/has-draft'
import { randomId } from '@/lib/random-id'
import { createStore } from '@/lib/store'
import { showFailure } from '@/lib/toasts'
import { type MediaFile, fileAddress, localFiles } from '../addresses'

export interface Upload {
  name: string
  preview: string
  /** Null if browsers cannot show it, or until it has been measured. */
  media: MediaFile | null
  /** Null until it is there. */
  address: string | null
  hasFailed: boolean
  /** Set if it failed and there still is a text to show it in. */
  retry?: () => void
}

const PREFIX = 'upload:'
export const isUpload = (src: string) => src.startsWith(PREFIX)
export const uploads = createStore<ReadonlyMap<string, Upload>>(new Map())

const update = (src: string, change: Partial<Upload>) => uploads.set(new Map(uploads.get()).set(src, { ...uploads.get().get(src)!, ...change }))

const PICTURE = /\.(png|jpe?g|gif|webp|avif)$/i
const VIDEO = /\.(mp4|webm|mov)$/i

/** The API goes by the name of a file too. */
export const isMediaFile = ({ name }: File) => PICTURE.test(name) || VIDEO.test(name)

const PATIENCE = 5000

/** How large it is on the screen. Null if this browser cannot show it after all. */
function measure(file: File, preview: string): Promise<MediaFile | null> {
  if (!isMediaFile(file)) return Promise.resolve(null)
  const isVideo = VIDEO.test(file.name)
  return new Promise((resolve) => {
    const finish = (width: number, height: number) => resolve(width > 0 && height > 0 ? { isVideo, size: { width, height } } : null)
    const element = isVideo ? document.createElement('video') : new Image()
    element.onerror = () => resolve(null)
    setTimeout(resolve, PATIENCE, null)
    if (element instanceof HTMLVideoElement) {
      element.preload = 'metadata'
      element.onloadedmetadata = () => finish(element.videoWidth, element.videoHeight)
    } else element.onload = () => finish(element.naturalWidth, element.naturalHeight)
    element.src = preview
  })
}

interface OnRetry {
  /** Whether there still is a text to show it in. */
  isOpen: () => boolean
  track: (done: Promise<boolean>) => void
}

async function send(src: string, issueId: string, file: File, onRetry: OnRetry): Promise<boolean> {
  uploading.add(src)
  try {
    const { preview } = uploads.get().get(src)!
    const media = await measure(file, preview)
    update(src, { media })
    const { name, size } = file
    const { id, uploadUrl } = await request<{ id: string; uploadUrl: string }>('POST', `/issues/${issueId}/attachments`, { name, size })
    await uploadFile(uploadUrl, file)
    if (media) localFiles.set(fileAddress(issueId, id, null), preview)
    update(src, { address: fileAddress(issueId, id, media) })
    return true
  } catch (error) {
    const again = () => {
      if (!uploads.get().get(src)!.hasFailed) return
      if (!onRetry.isOpen()) return showFailure(`${file.name} has to be added again, as you have left where it was.`)
      update(src, { hasFailed: false })
      onRetry.track(send(src, issueId, file, onRetry))
    }
    const retry = onRetry.isOpen() ? again : undefined
    update(src, { hasFailed: true, retry })
    showFailure(messageOf(error, `${file.name} could not be uploaded.`), retry && { label: 'Try again', run: retry })
    return false
  } finally {
    uploading.delete(src)
  }
}

/** Starts to upload a file. Answers with the address to show it under and whether it gets there, or with null if it is too large. */
export function startUpload(issueId: string, file: File, onRetry: OnRetry) {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    showFailure(`${file.name} is too large. A file can have up to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`)
    return null
  }
  const src = PREFIX + randomId()
  update(src, { name: file.name, preview: URL.createObjectURL(file), media: null, address: null, hasFailed: false })
  return { src, done: send(src, issueId, file, onRetry) }
}

/** Where a picture is or will be. Null while it is still on its way. */
export const addressOf = (src: string) => (isUpload(src) ? (uploads.get().get(src)?.address ?? null) : src)

/** A document as it can be saved: without what is not there yet, and with links to what cannot be shown. */
export function withAddresses(node: JSONContent): JSONContent {
  if (!node.content) return node
  return {
    ...node,
    content: node.content.flatMap((child): JSONContent[] => {
      const upload = child.type === 'image' && uploads.get().get(child.attrs!.src)
      if (!upload) return [withAddresses(child)]
      if (!upload.address) return []
      if (upload.media) return [{ ...child, attrs: { ...child.attrs, src: upload.address } }]
      return [{ type: 'text', text: upload.name, marks: [{ type: 'link', attrs: { href: upload.address, title: null } }] }]
    }),
  }
}
