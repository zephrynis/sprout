import { and, eq } from 'drizzle-orm'
import { isTeam, seesJoinedTeam } from './access.ts'
import type { Database } from './db/client.ts'
import { teams, users, workspaceMembers } from './db/schema.ts'

/** Between fences. One that is never closed goes on to the end of the text. */
const CODE_BLOCK = /^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*(`{3,}|~{3,})(?![`~]|.*`).*\n(?:[^]*?^[ \t>]*\1[`~]*[ \t]*$|[^]*)/gm
/** Between backticks, in the same paragraph or item of a list. */
const CODE = /(?<![`\\])(`+)(?!`)(?:(?!\n[ \t>]*(?:\n|[-*+][ \t]|\d+[.)][ \t]))[^])+?(?<!`)\1(?!`)/g
/** Not one in an email address, a link or `@types/node`. The web app marks the same ones, in its `mentions.ts`. */
const MENTION = /(?<![a-z0-9@/])@([a-z0-9][a-z0-9._-]{2,39})(?![a-z0-9._-]|[/@][a-z0-9])/gi

/** Which of these usernames a text mentions. What follows one at the end of a sentence could be part of it too. */
function mentionedIn(text: string, usernames: Set<string>) {
  const mentions = text.replace(/\r\n?/g, '\n').replace(CODE_BLOCK, '\n').replace(CODE, ' ').matchAll(MENTION)
  return new Set(
    Array.from(mentions, ([, written]) => {
      let username = written.toLowerCase()
      while (!usernames.has(username) && /[._-]$/.test(username)) username = username.slice(0, -1)
      return username
    }),
  )
}

/** The members who see the issue and whose username is mentioned in a text, but was not in the one it replaces. */
export async function newlyMentioned(database: Pick<Database, 'select'>, issueId: string, text: string, before = '') {
  if (!text.includes('@')) return []
  const members = await database
    .select({ id: users.id, username: users.username })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(teams, eq(teams.workspaceId, workspaceMembers.workspaceId))
    .where(and(isTeam({ issueId }), seesJoinedTeam))
    .orderBy(users.username)
  const usernames = new Set(members.map(({ username }) => username))
  const now = mentionedIn(text, usernames)
  const known = mentionedIn(before, usernames)
  return members.filter(({ username }) => now.has(username) && !known.has(username))
}
