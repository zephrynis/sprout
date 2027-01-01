/** The address if it is safe to open, resolved against the host's page so that it cannot point into Sprout. */
export function safeAddress(address: string | undefined, base: string | null = null) {
  let url: URL | null = null
  try {
    url = address ? new URL(address, base ?? undefined) : null
  } catch {
    // Not an address, so it is shown as plain text.
  }
  return url && ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null
}

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const FILE = new RegExp(`^/api/issues/(?:${ID}|[a-z0-9]+-\\d+)/attachments/${ID}(?:#(video=)?([1-9]\\d{0,4})x([1-9]\\d{0,4}))?$`, 'i')

export interface MediaFile {
  isVideo: boolean
  /** In pixels, so that there is room for it before it has loaded. Null if nobody has said. */
  size: { width: number; height: number } | null
}

/** What a text says about a file that was uploaded to an issue. Null for any other address. */
export function readFileAddress(address: string): MediaFile | null {
  const match = FILE.exec(address)
  if (!match) return null
  const [, video, width, height] = match
  return { isVideo: Boolean(video), size: width ? { width: Number(width), height: Number(height) } : null }
}

export const fileAddress = (issueId: string, id: string, media: MediaFile | null) =>
  `/api/issues/${issueId}/attachments/${id}${media?.size ? `#${media.isVideo ? 'video=' : ''}${media.size.width}x${media.size.height}` : ''}`

/** What was uploaded from this page, so that it does not have to be loaded back. */
export const localFiles = new Map<string, string>()
