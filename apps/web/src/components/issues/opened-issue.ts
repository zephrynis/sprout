/** Which issue is open. Its address can change meanwhile, and so can what that address leads to. */
import type { IssueDetail, SyncedIssue } from '@/lib/sync'

export interface Opened {
  viewer: string
  /** A key or an id. Empty if no issue is open. */
  address: string
  /** Undefined until there is an issue at that address. */
  id: string | undefined
  /** Stays the same for as long as this issue is open. */
  screen: string
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const isIssueId = (address: string) => UUID.test(address)

/** The address of the issue in a path of the app, or an empty text. */
export const issueAddressIn = (path: string) => /^\/issues\/([^/]+)/.exec(path)?.[1] ?? ''

/** `found`: the id of the issue that the address leads to now. */
export function follow(before: Opened | null, viewer: string, address: string, found: string | undefined): Opened {
  if (before?.viewer === viewer) {
    if (before.address === address) return before.id === undefined && found !== undefined ? { ...before, id: found } : before
    if (before.id !== undefined && before.id === found) return { ...before, address }
  }
  return { viewer, address, id: found, screen: `${viewer} ${address}` }
}

/** The address an open issue should have instead of its own, or null. Someone may be on the way to another `path`. */
export const betterAddress = ({ address }: Opened, path: string, key: string | undefined, isGuess: boolean) =>
  address !== '' && address === issueAddressIn(path) && key !== undefined && !isGuess && key !== address ? key : null

export interface ShownIssue {
  issue: SyncedIssue
  /** Whether its description and timeline are there. */
  isRead: boolean
  /** Not saved yet, so its key is a guess. */
  isNew: boolean
  /** What this was made from. */
  source: SyncedIssue
}

/**
 * What the page of an issue shows. It stays when the issue is gone because it was refused or is being deleted here,
 * and so does its text while that is read again: someone may be typing.
 */
export function showIssue(
  before: ShownIssue | null,
  { issue, isRead }: Pick<IssueDetail, 'issue' | 'isRead'>,
  { isNew, isDeleting }: { isNew: boolean; isDeleting: boolean },
): ShownIssue | null {
  if (!issue) return before && (before.isNew || isDeleting) ? before : null
  if (before?.source === issue && before.isNew === isNew) return before
  if (isRead || !before?.isRead) return { issue, isRead, isNew, source: issue }
  const { description, activity } = before.issue
  return { issue: { ...issue, description, activity }, isRead: true, isNew, source: issue }
}
