/** Uploaded pictures: what they may be, and where a user's profile picture is served from. */

/** The decoded image may be at most this big. The web app shrinks pictures well below it. */
export const MAX_AVATAR_BYTES = 256 * 1024

// Raster formats only. SVG can carry scripts, so it is never accepted.
const SIGNATURES: { contentType: string; matches: (bytes: Buffer) => boolean }[] = [
  { contentType: 'image/png', matches: (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  { contentType: 'image/jpeg', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    contentType: 'image/webp',
    matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
]

/**
 * Reads an uploaded picture from a `data:` URL. The type is decided by the file's own first
 * bytes, not by what the upload claims. Returns null if it is not a PNG, JPEG or WebP.
 */
export function readImageUpload(dataUrl: string) {
  const match = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl)
  if (!match) return null
  const bytes = Buffer.from(match[1], 'base64')
  const format = SIGNATURES.find((signature) => signature.matches(bytes))
  if (!format) return null
  return { contentType: format.contentType, data: match[1], size: bytes.length }
}

/** Address of a user's picture, or null if they have none. Changes whenever the picture does. */
export const avatarUrl = (userId: string, updatedAt: Date | null) =>
  updatedAt ? `/api/users/${userId}/avatar?v=${updatedAt.getTime()}` : null
