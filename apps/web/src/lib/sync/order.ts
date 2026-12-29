/** The order in which the API lists things. */
import type { IssueStatus, WorkspaceStatus } from '@/lib/types'

/** The database compares text byte by byte, which for UTF-8 is by code point. JavaScript puts surrogates too early. */
export function compareText(a: string, b: string) {
  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index++) {
    const one = a.charCodeAt(index)
    const other = b.charCodeAt(index)
    if (one !== other) return weigh(one) - weigh(other)
  }
  return a.length - b.length
}
const weigh = (unit: number) => (unit < 0xd800 ? unit : unit < 0xe000 ? unit + 0x2000 : unit - 0x800)

type Named = { id: string; name: string }
type Created = { id: string; createdAt: string }

export const byName = (a: Named, b: Named) => compareText(a.name, b.name) || compareText(a.id, b.id)
export const byCreation = (a: Created, b: Created) => compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id)

const CATEGORIES: IssueStatus[] = ['backlog', 'todo', 'in_progress', 'done']
export const byPlace = (a: WorkspaceStatus, b: WorkspaceStatus) =>
  CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.position - b.position || compareText(a.id, b.id)
