import { useSyncExternalStore } from 'react'
import type { DraftComment } from '@/lib/api/pull-requests'
import { randomId } from '@/lib/random-id'
import { useSession } from '@/lib/session'

/** A line comment that waits to be sent with a review. */
export interface PendingComment extends DraftComment {
  id: string
  /** The commit it was written about, to notice when the lines may have moved. */
  headSha: string
}
export interface ReviewDraft {
  body: string
  comments: PendingComment[]
}
const EMPTY: ReviewDraft = { body: '', comments: [] }

/**
 * A review that has not been sent yet. It is kept in this browser only, for this person, and so
 * survives a reload but does not follow them to another device.
 */
const listeners = new Set<() => void>()
const parsed = new Map<string, { text: string | null; draft: ReviewDraft }>()

function read(key: string): ReviewDraft {
  const text = window.localStorage.getItem(key)
  const known = parsed.get(key)
  if (known && known.text === text) return known.draft
  let draft = EMPTY
  try {
    if (text) draft = { ...EMPTY, ...(JSON.parse(text) as ReviewDraft) }
  } catch {
    // Something else wrote there. Start afresh.
  }
  parsed.set(key, { text, draft })
  return draft
}

function write(key: string, draft: ReviewDraft) {
  if (draft.body === '' && draft.comments.length === 0) window.localStorage.removeItem(key)
  else window.localStorage.setItem(key, JSON.stringify(draft))
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Another tab with the same pull request.
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export function useReviewDraft(pullRequestId: string) {
  const userId = useSession()?.user.id ?? ''
  const key = `sprout.review.${userId}.${pullRequestId}`
  const draft = useSyncExternalStore(subscribe, () => read(key))
  return {
    draft,
    setBody: (body: string) => write(key, { ...read(key), body }),
    add: (comment: DraftComment, headSha: string) => {
      const now = read(key)
      write(key, { ...now, comments: [...now.comments, { ...comment, id: randomId(), headSha }] })
    },
    change: (id: string, body: string) => {
      const now = read(key)
      write(key, { ...now, comments: now.comments.map((comment) => (comment.id === id ? { ...comment, body } : comment)) })
    },
    remove: (id: string) => {
      const now = read(key)
      write(key, { ...now, comments: now.comments.filter((comment) => comment.id !== id) })
    },
    clear: () => write(key, EMPTY),
  }
}
