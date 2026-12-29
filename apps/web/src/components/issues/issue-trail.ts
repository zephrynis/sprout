/** The list that issues are being read from, so that an issue leads to the next one, and back to the same place in the list. */
interface Trail {
  ids: string[]
  /** Where the list is in the browser's history. */
  index: number
  /** The issue that was open last. */
  last: string
  /** The button that was pressed with a key to get there. The page of that issue has its own, which then gets the focus. */
  button?: 'previous' | 'next'
}

let trail: Trail | null = null

export function startTrail(next: Trail) {
  trail = next
}

/**
 * Where an issue is in the list it was opened from. Null if it was reached in another way: what a list leads to comes
 * right after it in the browser's history, and stepping through the list stays there. `index` is where the issue is.
 */
export function followTrail(id: string, index: number) {
  if (trail?.index !== index - 1) return null
  const at = trail.ids.indexOf(id)
  if (at === -1) return null
  trail.last = id
  const { ids, button } = trail
  return { position: at + 1, total: ids.length, previous: ids[at - 1], next: ids[at + 1], button }
}

export function stepWith(button: Trail['button']) {
  if (trail) trail.button = button
}

/**
 * For the list that the trail began in: the issue that was open last, and then those nearest to it, in case it is no
 * longer listed. Empty for any other list, which starts at its top.
 */
export function endTrail(index: number) {
  const ended = trail
  trail = null
  if (ended?.index !== index) return []
  const at = ended.ids.indexOf(ended.last)
  return [...ended.ids.slice(at), ...ended.ids.slice(0, at).toReversed()]
}
