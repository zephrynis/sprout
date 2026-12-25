/**
 * Exactly what an agent is sent about an issue. The starter reads it first, because an issue can be
 * written by anyone in the workspace and can hold instructions of its own.
 */
import { and, asc, eq } from 'drizzle-orm'
import type { Database } from '../db/client.ts'
import { issueEvents, issues, users } from '../db/schema.ts'
import { isProven } from './provider-trial.ts'

/** The runner takes 200,000 characters. */
const MAX_COMMENTS = 100_000

/** A repository that the run can use, as the code host described it to the starter. */
interface Repository {
  name: string
  branch: string
  visibility: string
  canWrite: boolean
  integration: { baseUrl: string }
}

/** Where the code is, or how to get it. */
function aboutCode(repositories: Repository[]) {
  if (repositories.length === 1) {
    const [{ name, branch }] = repositories
    return `Work on the issue below, in the repository ${name}. Its files are in /work/${name}, on the branch ${branch}.`
  }
  const lines = repositories.map(({ name, visibility, canWrite, integration }) => {
    const isPublic = visibility === 'public'
    const facts = [...(isPublic ? [] : ['private']), ...(!canWrite ? ['read only'] : isPublic && isProven(integration.baseUrl) ? [] : ['cannot be published to'])]
    return `- ${name}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`
  })
  return [
    'Work on the issue below. You can use the repositories in this list, and none of them is here yet. The tool `open` downloads one to /work/<owner>/<name>. Open only those that the work needs.',
    ...(repositories.some(({ visibility }) => visibility !== 'public')
      ? ['Once you have opened a private one, Sprout may refuse to publish to public ones for the rest of your work. So do that only if you have to, and publish what is ready before.']
      : []),
    `\n${lines.join('\n')}`,
  ].join('\n')
}

type Issue = typeof issues.$inferSelect

/** What comes between the rest and the starter's own note, so that the page can show the whole text while they type. */
export const BEFORE_NOTE = '\n\nNote from the person who started this:\n\n'

/** `authors`: who wrote the parts that are not Sprout's, each once. */
export async function promptFor(database: Database, issue: Issue, repositories: Repository[], note: string) {
  const [author] = issue.createdById ? await database.select({ name: users.name }).from(users).where(eq(users.id, issue.createdById)) : []
  const rows = await database
    .select({ name: users.name, body: issueEvents.body })
    .from(issueEvents)
    .leftJoin(users, eq(users.id, issueEvents.actorId))
    .where(and(eq(issueEvents.issueId, issue.id), eq(issueEvents.type, 'commented')))
    .orderBy(asc(issueEvents.createdAt), asc(issueEvents.id))

  const by = (name?: string | null) => name ?? 'someone who has left'
  const written = rows.filter(({ body }) => body)
  const comments = written.map(({ name, body }) => `Comment by ${by(name)}:\n\n${body}`)
  // The latest say most about what is wanted now.
  let left = MAX_COMMENTS
  const from = comments.findLastIndex((comment) => (left -= comment.length) < 0) + 1
  const input = [
    aboutCode(repositories),
    [
      'Use your file tools to read and change files, and the tool `run` for commands, including git and the tests.',
      'Commands can usually reach the internet, for example to install packages or read documentation, but nothing on a private network. Never send code or anything else from here to anyone, except by publishing your work.',
      'If there is an AGENTS.md or CLAUDE.md, read it first and follow its conventions.',
      'Commit your work with clear messages. Nobody can answer questions while you work, so decide yourself and say at the end what you decided.',
    ].join('\n'),
    `# ${issue.key}: ${issue.title}\n\nWritten by ${by(author?.name)}:\n\n${issue.description || '(No description.)'}`,
    ...(from > 0 ? [`(${from} earlier comments are left out.)`] : []),
    ...comments.slice(from),
  ].join('\n\n')
  return {
    input: note ? input + BEFORE_NOTE + note : input,
    authors: [...new Set([author, ...written.slice(from)].map((one) => by(one?.name)))],
  }
}
