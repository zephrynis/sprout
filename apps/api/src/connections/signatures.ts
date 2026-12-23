import { createHmac, timingSafeEqual } from 'node:crypto'

/** Whether this is the body's HMAC-SHA256, compared without giving away how much of it was right. */
export function isSigned(signature: string | null | undefined, body: Buffer, secret: string | Buffer, encoding: 'hex' | 'base64' = 'hex') {
  const given = Buffer.from(signature ?? '', encoding)
  const expected = createHmac('sha256', secret).update(body).digest()
  // timingSafeEqual throws when the lengths differ.
  return given.length === expected.length && timingSafeEqual(given, expected)
}
