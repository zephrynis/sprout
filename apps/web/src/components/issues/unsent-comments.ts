/** Comments that could not be sent, until the box they were written in is there again: its page may be gone by then. */
import { useSyncExternalStore } from 'react'
import { queryClient } from '@/lib/query-client'
import { viewerIn } from '@/lib/session'

export interface Written {
  body: string
  files: File[]
}

const unsent = new Map<string, Written>()
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** `about` is the id of the issue, or of the comment that was replied to. */
const keyOf = (about: string) => `${viewerIn(queryClient)} ${about}`

export function join(first: Written, second: Written): Written {
  return { body: [first.body, second.body].filter(Boolean).join('\n\n'), files: [...first.files, ...second.files] }
}

export function keepUnsent(about: string, written: Written) {
  const before = unsent.get(keyOf(about))
  unsent.set(keyOf(about), before ? join(before, written) : written)
  tell()
}

export function dropUnsent(about: string) {
  if (unsent.delete(keyOf(about))) tell()
}

export function useUnsent(about: string) {
  const read = () => unsent.get(keyOf(about))
  return useSyncExternalStore(subscribe, read, read)
}
