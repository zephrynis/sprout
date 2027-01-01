import type { Member } from '@/lib/api/client'

/** The same ones that the API notifies people of, in its `mentions.ts`. */
export const MENTION = /(?<![a-z0-9@/])(@[a-z0-9][a-z0-9._-]{2,39})(?![a-z0-9._-]|[/@][a-z0-9])/i

export const namesOf = (members: Member[]) => new Map(members.map(({ username, name }) => [username, name]))

/** Who is meant by something like `@someone.`, and how much of it is their username. Null if nobody has that name. */
export function readMention(written: string, names: Map<string, string>) {
  let username = written.slice(1).toLowerCase()
  while (!names.has(username) && /[._-]$/.test(username)) username = username.slice(0, -1)
  const name = names.get(username)
  return name ? { name, length: 1 + username.length } : null
}
