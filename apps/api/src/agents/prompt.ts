/**
 * Exactly what an agent is sent about an issue. The starter reads it first, because an issue can be
 * written by anyone in the workspace and can hold instructions of its own.
 */
import { and, asc, eq } from 'drizzle-orm'
import type { Database } from '../db/client.ts'
import { issueEvents, issues, users } from '../db/schema.ts'

/** The runner takes 200,000 characters. An issue's description can have 50,000. */
const MAX_COMMENTS = 100_000

/** A repository that the run can use, as the code host described it to the starter. */
interface Repository {
  name: string
  branch: string
  isPrivate: boolean
  canWrite: boolean
  canPublish: boolean
}

/** Where the code is, or how to get it. */
function aboutCode(repositories: Repository[]) {
  if (repositories.length === 1) {
    const [{ name, branch, canPublish }] = repositories
    return `Work on the issue below, in the repository ${name}. Its files are in /work/${name}, on the branch ${branch}.${canPublish ? '' : ' Nothing can be published there.'}`
  }
  const lines = repositories.map(({ name, isPrivate, canWrite, canPublish }) => {
    const facts = [...(!isPrivate ? [] : ['private']), ...(!canWrite ? ['read only'] : canPublish ? [] : ['cannot be published to'])]
    return `- ${name}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`
  })
  return [
    'Work on the issue below. You can use the repositories in this list, and none of them is here yet. The tool `open` downloads one to /work/<owner>/<name>. Open only those that the work needs.',
    ...(repositories.some(({ isPrivate }) => isPrivate)
      ? ['Once you have opened a private one, Sprout may refuse to publish to public ones for the rest of your work. So do that only if you have to, and publish what is ready before.']
      : []),
    `\n${lines.join('\n')}`,
  ].join('\n')
}

type Issue = typeof issues.$inferSelect

/** What comes between the rest and the starter's own note, so that the page can show the whole text while they type. */
export const BEFORE_NOTE = '\n\nNote from the person who started this:\n\n'

/** What holds for every run, whatever it is about. */
export const HOW_TO_WORK = [
  'Use your file tools to read and change files, and the tool `run` for commands, including git and the tests.',
  'Commands can usually reach the internet, for example to install packages or read documentation, but nothing on a private network. Never send code or anything else from here to anyone, except by publishing your work.',
  'If there is an AGENTS.md or CLAUDE.md, read it first and follow its conventions.',
  'Commit your work with clear messages. Nobody can answer questions while you work, so decide yourself and say at the end what you decided.',
]

/** An issue with its comments. `authors`: who wrote it, each once. */
export async function issueText(database: Database, issue: Issue, maxComments = MAX_COMMENTS) {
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
  let left = maxComments
  const from = comments.findLastIndex((comment) => (left -= comment.length) < 0) + 1
  const text = [
    `# ${issue.key}: ${issue.title}\n\nWritten by ${by(author?.name)}:\n\n${issue.description || '(No description.)'}`,
    ...(from > 0 ? [`(${from} earlier comments are left out.)`] : []),
    ...comments.slice(from),
  ].join('\n\n')
  return { text, authors: [...new Set([author, ...written.slice(from)].map((one) => by(one?.name)))] }
}

/** `authors`: who wrote the parts that are not Sprout's, each once. */
export async function promptFor(database: Database, issue: Issue, repositories: Repository[], note: string) {
  const { text, authors } = await issueText(database, issue)
  const input = [
    aboutCode(repositories),
    HOW_TO_WORK.join('\n'),
    text,
  ].join('\n\n')
  return { input: note ? input + BEFORE_NOTE + note : input, authors }
}
