import { useSyncExternalStore } from 'react'

/** A value that lives outside React. What reads part of it with `useStore` is only drawn again when that part changes. */
export function createStore<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next: T) {
      value = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

export type Store<T> = ReturnType<typeof createStore<T>>

export const useStore = <T, S>(store: Store<T>, select: (value: T) => S) =>
  useSyncExternalStore(store.subscribe, () => select(store.get()))
