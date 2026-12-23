/**
 * Keeps what the host said about an open page, in memory only: descriptions and comments are never
 * written to the database. For a minute it answers for the host, so that several people reading one
 * pull request do not each cost a request. After that it is the last known copy, which is only given
 * to those who ask for one and say on the page that it is, while it is read again.
 *
 * Who may read a pull request is checked before this is asked, each time. A copy also belongs to a
 * `scope`, which says how it was read: one made through another connection, or before anything about
 * the connection changed, is thrown away. What someone may do is never kept here.
 */
import { ProviderError } from '../connections/client.ts'

const KEEP_MS = 60_000
/** A last known copy is of no use after this. */
const LAST_MS = 24 * 60 * 60_000
const MAX_ENTRIES = 200
/** In characters, for everything together. */
const MAX_SIZE = 32_000_000

interface Entry {
  repositoryId: string
  scope: string
  copy: { value: unknown; readAt: number; size: number } | null
  /** Something is known to have changed since the copy was made. */
  isOutdated: boolean
  /** Only useful for a minute, not as a last known copy. */
  isBrief: boolean
  reading: Promise<unknown> | null
}

const entries = new Map<string, Entry>()

export interface PageKey {
  pullRequestId: string
  repositoryId: string
  part: string
  /** How it is read. A copy made in any other way does not count. */
  scope: string
}

export interface KeptPage<T> {
  value: T
  /** When the last known copy was read, or null if this is what the host says now. */
  asOf: Date | null
}

/**
 * Part of a pull request's page: as kept within the last minute, or read now. With `last`, an older
 * copy is given at once instead, and read again in the background.
 */
export async function keptPage<T>(
  { pullRequestId, repositoryId, part, scope }: PageKey,
  read: () => Promise<T>,
  { last = false, isBrief = false }: { last?: boolean; isBrief?: boolean } = {},
): Promise<KeptPage<T>> {
  sweep()
  const key = `${pullRequestId}/${part}`
  let entry = entries.get(key)
  if (entry?.scope !== scope) entry = { repositoryId, scope, copy: null, isOutdated: false, isBrief, reading: null }
  // The one asked for longest ago is first, and the first to go.
  entries.delete(key)
  entries.set(key, entry)
  const { copy } = entry
  if (copy && !entry.isOutdated && copy.readAt > Date.now() - KEEP_MS) return { value: copy.value as T, asOf: null }
  const reading = (entry.reading ?? begin(key, entry, read)) as Promise<T>
  if (copy && last) {
    // Whoever asks next for what is there now is told if this fails.
    reading.catch(() => {})
    return { value: copy.value as T, asOf: new Date(copy.readAt) }
  }
  return { value: await reading, asOf: null }
}

function begin(key: string, entry: Entry, read: () => Promise<unknown>) {
  const readAt = Date.now()
  /** False once something changed meanwhile, or the entry was thrown away: then this is not worth keeping. */
  const counts = () => entries.get(key) === entry && entry.reading === reading
  const reading: Promise<unknown> = read().then(
    (value) => {
      if (counts()) {
        entry.copy = { value, readAt, size: JSON.stringify(value)?.length ?? 0 }
        entry.isOutdated = false
        entry.reading = null
        trim()
      }
      return value
    },
    (error: unknown) => {
      // Refused, rather than out of reach: nothing read here before may be shown any more.
      if (error instanceof ProviderError && (error.isAnswer || error.kind === 'rejected')) forgetRepository(entry.repositoryId)
      else if (counts()) {
        entry.reading = null
        if (!entry.copy) entries.delete(key)
      }
      throw error
    },
  )
  entry.reading = reading
  return reading
}

function trim() {
  let size = 0
  for (const { copy } of entries.values()) size += copy?.size ?? 0
  for (const [key, { copy }] of entries) {
    if (entries.size <= MAX_ENTRIES && size <= MAX_SIZE) return
    entries.delete(key)
    size -= copy?.size ?? 0
  }
}

function sweep() {
  const now = Date.now()
  for (const [key, { copy, isBrief, reading }] of entries) {
    if (copy && !reading && copy.readAt <= now - (isBrief ? KEEP_MS : LAST_MS)) entries.delete(key)
  }
}
// Also when nobody is asking, so that nothing stays in memory for longer than it is meant to.
setInterval(sweep, KEEP_MS).unref()

/** Something about it changed. What is kept is only a last known copy from now on. */
export function outdatePages(pullRequestId: string) {
  for (const [key, entry] of entries) {
    if (!key.startsWith(`${pullRequestId}/`)) continue
    if (entry.copy && !entry.isBrief) Object.assign(entry, { isOutdated: true, reading: null })
    else entries.delete(key)
  }
}

/** Nothing read from this repository may be shown again. */
export function forgetRepository(repositoryId: string) {
  for (const [key, entry] of entries) if (entry.repositoryId === repositoryId) entries.delete(key)
}

/** For tests. */
export const pagesForTests = {
  clear: () => entries.clear(),
  count: () => entries.size,
  /** As if everything had been read this much earlier. */
  age(ms: number) {
    for (const { copy } of entries.values()) if (copy) copy.readAt -= ms
  },
  MAX_ENTRIES,
  MAX_SIZE,
}
