/**
 * Encrypts secrets before they are stored, with a key that never enters the database, so a
 * copy of the database alone does not reveal them.
 *
 * `SPROUT_SECRET_KEY` is 32 random bytes in base64. To change it, set the new key and move the
 * old one to `SPROUT_SECRET_KEY_PREVIOUS`: new values use the first, and either can decrypt.
 *
 * A stored value is `v1.<key id>.<nonce>.<ciphertext and tag>` (AES-256-GCM).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const VERSION = 'v1'
const NONCE_BYTES = 12
const TAG_BYTES = 16

/** Where a value is stored. It is bound to this place, so it cannot be decrypted from any other. */
export interface SecretLocation {
  table: string
  column: string
  id: string
}

interface Key {
  id: string
  bytes: Buffer
}

/** A stored secret could not be decrypted. The message is safe to log. */
export class SecretError extends Error {}

function readKey(name: string): Key | null {
  // Compose passes a variable that is not set as an empty string.
  const value = process.env[name]?.trim()
  if (!value) return null
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error(`${name} must be 32 bytes in base64. Create one with: openssl rand -base64 32`)
  }
  const bytes = Buffer.from(value, 'base64')
  // Says which key a value needs without giving the key away.
  return { id: createHash('sha256').update('sprout-key-id:').update(bytes).digest('hex').slice(0, 8), bytes }
}

/** The keys in use, or null if none is set. Throws if one is malformed. */
export function secretKeys(): { current: Key; previous: Key | null } | null {
  const current = readKey('SPROUT_SECRET_KEY')
  const previous = readKey('SPROUT_SECRET_KEY_PREVIOUS')
  if (current) return { current, previous }
  if (previous) throw new Error('SPROUT_SECRET_KEY_PREVIOUS is set without SPROUT_SECRET_KEY.')
  return null
}

const associatedData = ({ table, column, id }: SecretLocation) => Buffer.from(JSON.stringify([table, column, id]))

/** Encrypts a value for one place in the database. Needs a key: check `secretKeys()` first. */
export function encryptSecret(value: string, location: SecretLocation): string {
  const keys = secretKeys()
  if (!keys) throw new SecretError('SPROUT_SECRET_KEY is not set.')
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', keys.current.bytes, nonce, { authTagLength: TAG_BYTES })
  cipher.setAAD(associatedData(location))
  const sealed = Buffer.concat([cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()])
  return [VERSION, keys.current.id, nonce.toString('base64url'), sealed.toString('base64url')].join('.')
}

/** Decrypts a stored value. Throws `SecretError` if the key is missing, or the value was altered or moved. */
export function decryptSecret(stored: string, location: SecretLocation): string {
  const [version, keyId, nonceText, sealedText, ...rest] = stored.split('.')
  const nonce = Buffer.from(nonceText ?? '', 'base64url')
  const sealed = Buffer.from(sealedText ?? '', 'base64url')
  if (version !== VERSION || rest.length > 0 || nonce.length !== NONCE_BYTES || sealed.length < TAG_BYTES) {
    throw new SecretError('The stored secret is not in a known format.')
  }
  const keys = secretKeys()
  const key = [keys?.current, keys?.previous].find((candidate) => candidate?.id === keyId)
  if (!key) throw new SecretError(`The stored secret needs the encryption key with ID ${keyId}, which is not set.`)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.bytes, nonce, { authTagLength: TAG_BYTES })
    decipher.setAAD(associatedData(location))
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES))
    return Buffer.concat([decipher.update(sealed.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8')
  } catch {
    throw new SecretError('The stored secret was altered, or belongs somewhere else.')
  }
}

/** Which key a stored value was encrypted with. */
export const secretKeyId = (stored: string) => stored.split('.')[1]

/** Whether a stored value already uses the current key, rather than the previous one. */
export const usesCurrentKey = (stored: string) => secretKeyId(stored) === secretKeys()?.current.id
