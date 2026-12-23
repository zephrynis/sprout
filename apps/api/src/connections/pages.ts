import type { ZodType } from 'zod'
import type { ProviderClient } from './client.ts'

/** Nobody picks from more than this, and it bounds how long a listing can take. */
const MAX_PAGES = 10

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
  },
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = []
  const [sizeName, size] = options.size
  for (let page = 1; page <= (options.maxPages ?? MAX_PAGES); page++) {
    const response = await client.api(path, { query: { ...options.query, [sizeName]: size, page } })
    const parsed = options.page.safeParse(response.data)
    if (!parsed.success) throw client.unexpected()
    items.push(...parsed.data)
    const total = options.totalHeader ? Number(response.headers[options.totalHeader] ?? NaN) : NaN
    const isLast = Number.isNaN(total) ? parsed.data.length < size : items.length >= total
    if (isLast || parsed.data.length === 0) return { items, truncated: false }
  }
  return { items, truncated: true }
}
