import type { ZodType } from 'zod'
import type { ProviderClient, ProviderResponse } from './client.ts'

/** Nobody picks from more than this, and it bounds how long a listing can take. */
const MAX_PAGES = 10
/** How many pages are asked for at the same time when it is known how many to expect. */
const AT_ONCE = 6

/**
 * Reads a list a page at a time. Pages are asked for by number rather than by following the
 * links in the response, so a response cannot say where the credentials go next.
 */
export async function readPages<T>(
  client: ProviderClient,
  path: string,
  options: {
    query?: Record<string, string | number>
    /** What the provider calls the page size, and the size to ask for. */
    size: [name: string, count: number]
    /** Picks the items out of a page. */
    page: ZodType<T[]>
    /** Header holding how many items there are in all, for providers that may send short pages. */
    totalHeader?: string
    /** Reads fewer or more pages than usual. */
    maxPages?: number
    /** About how many items there are, if known: those pages are read at the same time. More or fewer does no harm. */
    expected?: number | null
  },
): Promise<{ items: T[]; truncated: boolean; pages: number }> {
  const items: T[] = []
  const [sizeName, size] = options.size
  const maxPages = options.maxPages ?? MAX_PAGES
  const ask = (page: number) => client.api(path, { query: { ...options.query, [sizeName]: size, page } })
  const likely = Math.min(Math.ceil((options.expected ?? 0) / size), maxPages)
  let ahead: ProviderResponse[] = []
  for (let page = 1; page <= maxPages; page++) {
    if (ahead.length === 0 && page < likely) {
      const asked = Array.from({ length: Math.min(AT_ONCE, likely - page + 1) }, (_, index) => ask(page + index))
      // If one fails the others still end first, so that trying again does not add to those under way.
      await Promise.allSettled(asked)
      ahead = await Promise.all(asked)
    }
    const response = ahead.shift() ?? (await ask(page))
    const parsed = options.page.safeParse(response.data)
    if (!parsed.success) throw client.unexpected()
    items.push(...parsed.data)
    const total = options.totalHeader ? Number(response.headers[options.totalHeader] ?? NaN) : NaN
    const isLast = Number.isNaN(total) ? parsed.data.length < size : items.length >= total
    if (isLast || parsed.data.length === 0) return { items, truncated: false, pages: page }
  }
  return { items, truncated: true, pages: maxPages }
}
