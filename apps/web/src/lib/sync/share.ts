/** Keeping what is equal identical, so that whatever is drawn from it is not drawn again. */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * `after`, with every part that is equal to the same part of `before` replaced by that one. Only for plain data
 * that was just made, as what differs is copied.
 */
export function share<T>(before: unknown, after: T): T {
  if (before === after || !isObject(before) || !isObject(after)) return after
  if (Array.isArray(before) !== Array.isArray(after)) return after
  const names = Object.keys(after)
  let isEqual = names.length === Object.keys(before).length
  const merged: Record<string, unknown> = Array.isArray(after) ? ([] as never) : {}
  for (const name of names) {
    merged[name] = share(before[name], after[name])
    if (merged[name] !== before[name] || !(name in before)) isEqual = false
  }
  return (isEqual ? before : merged) as T
}

/** The list there was, if it holds the very same items. */
export const keepList = <T>(before: T[] | undefined, after: T[]) =>
  before?.length === after.length && before.every((item, index) => item === after[index]) ? before : after
