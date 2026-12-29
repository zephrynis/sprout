import { useState } from 'react'

/** The ids of what is folded, remembered in this browser. */
export function useFolded(storageKey: string) {
  const read = (): string[] => JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
  const [folded, setFolded] = useState(read)
  function toggle(id: string) {
    // Another tab may have folded something else since.
    const others = read().filter((one) => one !== id)
    const next = folded.includes(id) ? others : [...others, id]
    window.localStorage.setItem(storageKey, JSON.stringify(next))
    setFolded(next)
  }
  return { folded, toggle }
}
