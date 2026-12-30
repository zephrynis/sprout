/** What becomes of the key that is stored for a model when its connection is changed. */

interface Server {
  provider: string
  /** Null for Anthropic. */
  baseUrl: string | null
}

const originOf = (address: string | null) => (address && URL.canParse(address.trim()) ? new URL(address.trim()).origin : null)

/** Whether the stored key stays in use. It only ever goes to the server it was entered for, and the API holds to the same. */
export const carriesOver = (stored: (Server & { hasKey: boolean }) | null, next: Server) =>
  stored?.hasKey === true && stored.provider === next.provider && originOf(stored.baseUrl) === originOf(next.baseUrl)

/** What to send as the key: the one that was typed, null for none, or undefined to keep what is stored. */
export function keyToSend(stored: (Server & { hasKey: boolean }) | null, next: Server, typed: string, drop: boolean) {
  if (typed.trim()) return typed.trim()
  // If none is known to be stored there is none to give up. Another owner may have entered one since.
  if (!stored?.hasKey || next.provider !== 'openai') return undefined
  return drop || !carriesOver(stored, next) ? null : undefined
}
