/**
 * Keeps what the host said about an open page for a minute, in memory, so that several people
 * reading one pull request do not each cost a request. Who may read it is checked before this is
 * asked. What someone may do is never kept.
 */
const KEEP_MS = 60_000
const MAX_ENTRIES = 60

interface Entry {
  value: Promise<unknown>
  until: number
}

const entries = new Map<string, Entry>()

/** The kept answer for part of a pull request's page, or a new one. Failures are not kept. */
export function keptPage<T>(pullRequestId: string, part: string, read: () => Promise<T>): Promise<T> {
  const key = `${pullRequestId}/${part}`
  const now = Date.now()
  for (const [other, { until }] of entries) if (until <= now) entries.delete(other)
  const kept = entries.get(key)
  if (kept) return kept.value as Promise<T>
  const value = read()
  const entry = { value, until: now + KEEP_MS }
  entries.set(key, entry)
  value.catch(() => {
    if (entries.get(key) === entry) entries.delete(key)
  })
  // The oldest is first, because entries are added at the end and never moved.
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!)
  return value
}

export function forgetPages(pullRequestId: string) {
  for (const key of entries.keys()) if (key.startsWith(`${pullRequestId}/`)) entries.delete(key)
}
