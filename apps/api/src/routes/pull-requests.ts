/** Pull requests of the repositories a workspace shows. Every member can read them, but not guests. */
import { and, eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { personOf } from '../access.ts'
import { readGuidePage, startGuide } from '../ai/guides.ts'
import { type AppEnv, refuseGuests, requireSession } from '../auth.ts'
import { ProviderError } from '../connections/client.ts'
import { findProvider } from '../connections/registry.ts'
import { db } from '../db/client.ts'
import { issues, pullRequestReviewed } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { isIssue } from '../issue-changes.ts'
import { act, chooseAccount, followUp, listActions, openPull, readAsActor, showAbilities } from '../pulls/acting.ts'
import { markAgentReviews } from '../pulls/agent-reviews.ts'
import { linkIssue, unlinkIssue } from '../pulls/links.ts'
import {
  PULL_STATES,
  accountsOf,
  findByUrl,
  findPull,
  listPulls,
  readChecks,
  readConversation,
  readFile,
  readingFailed,
  showFiles,
  showPull,
} from '../pulls/reading.ts'
import { findRepository } from '../pulls/repositories.ts'
import { syncPullRequest } from '../pulls/sync.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const listQuery = z.object({
  view: z.enum(['review', 'created', 'all']).default('all'),
  state: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(z.enum(PULL_STATES)).min(1))
    .default(['draft', 'open']),
  repositoryId: z.uuid().optional(),
})

const reviewedBody = z.object({
  path: z.string().min(1).max(4096),
  /** Says which changes were reviewed, so that a later push clears the mark. */
  hash: z.string().regex(/^[0-9a-f]{32}$/),
  reviewed: z.boolean(),
})

/** Reads from the host on someone's behalf, which costs the workspace's connection a request. */
const countRead = (c: Context<AppEnv>) => countAttempt(c, LIMITS.readPullRequestPerUser, c.var.auth.user.id)

async function findIssue(c: Context<AppEnv>, key: string) {
  const [issue] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(isIssue(personOf(c.var.auth), key.toUpperCase()))
  if (!issue) throw notFound('Issue')
  return issue
}

const text = z.string().max(60_000)
const words = text.refine((value) => value.trim() !== '', 'Write something first.')
const sha = z.string().regex(/^[0-9a-f]{40,64}$/)
const hostId = z.string().min(1).max(200)
const hostName = z.string().regex(/^[\w.-]{1,100}$/)
const person = z.object({ id: hostId, name: hostName })
/** A branch as git allows it, so that nothing else can hide in the name. */
const branch = z.string().min(1).max(250).regex(/^(?![-/])(?!.*(?:\.\.|@\{|\/\/))[^\s~^:?*[\]\\\x00-\x1f\x7f]+(?<![/.])$/, 'That is not the name of a branch.')
const title = z.string().trim().min(1).max(250)
const merging = {
  method: z.enum(['merge', 'squash', 'rebase', 'queue']),
  title: z.string().max(500).optional(),
  message: text.optional(),
  /** What the person was told would be merged too. Refused unless that is exactly what would be. */
  stack: z
    .object({ base: z.string().min(1).max(250), below: z.array(z.object({ number: z.number().int().positive(), headSha: sha })).min(1).max(100) })
    .optional(),
}

/** Everything that can be done. Anything else in the request, such as an option to skip rules, is dropped here. */
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('comment'), body: words }),
  z.object({ kind: z.literal('edit_comment'), commentId: hostId, body: words }),
  z.object({ kind: z.literal('delete_comment'), commentId: hostId }),
  z
    .object({
      kind: z.literal('review'),
      verdict: z.enum(['comment', 'approve', 'request_changes']),
      body: text,
      comments: z
        .array(
          z.object({
            path: z.string().min(1).max(4096),
            side: z.enum(['old', 'new']),
            line: z.number().int().positive(),
            startLine: z.number().int().positive().optional(),
            body: words,
          }),
        )
        .max(100),
    })
    .refine((review) => review.verdict === 'approve' || review.body.trim() !== '' || review.comments.length > 0, 'Write something first.'),
  z.object({ kind: z.literal('reply'), threadId: hostId, body: words }),
  z.object({ kind: z.literal('resolve'), threadId: hostId, resolved: z.boolean() }),
  z.object({ kind: z.literal('request_reviewers'), add: z.array(person).max(20), remove: z.array(person).max(20) }),
  z.object({ kind: z.literal('merge'), ...merging }),
  z.object({ kind: z.literal('enable_auto_merge'), ...merging }),
  z.object({ kind: z.literal('edit'), title: title.optional(), description: text.optional() }).refine((edit) => edit.title !== undefined || edit.description !== undefined, 'Change something first.'),
  z.object({ kind: z.literal('labels'), labels: z.array(z.string().min(1).max(255)).max(100) }),
  ...(['disable_auto_merge', 'update_branch', 'draft', 'ready', 'close', 'reopen', 'rerun_checks'] as const).map((kind) => z.object({ kind: z.literal(kind) })),
])

const actionBody = z.object({
  /** Made by the browser for each press of a button. Sending the same one twice acts once. */
  requestId: z.uuid(),
  /** The account the person was shown. Refused if another one would be used by now. */
  connectionId: z.uuid(),
  /** The commit the person was looking at. */
  headSha: sha,
  action,
})
const openBody = z.object({
  requestId: z.uuid(),
  connectionId: z.uuid(),
  repositoryId: z.uuid(),
  title,
  description: text.default(''),
  source: branch,
  target: branch,
  draft: z.boolean().default(false),
})

export const pullRequestRoutes = new Hono<AppEnv>()
  .use(refuseGuests)
  .get('/', async (c) => {
    const query = listQuery.safeParse(c.req.query())
    if (!query.success) throw new ApiError(400, 'invalid_request', `${query.error.issues[0].path.join('.')}: ${query.error.issues[0].message}`)
    return c.json(await listPulls(c.var.auth, { ...query.data, states: query.data.state }))
  })

  /** Opens one between two branches, as the person themselves. */
  .post('/', jsonBody(openBody), async (c) => {
    requireSession(c.var.auth)
    const { repositoryId, ...input } = c.req.valid('json')
    const { repository, integration } = await findRepository(c.var.auth, repositoryId)
    countAttempt(c, LIMITS.pullRequestActionPerUser, c.var.auth.user.id)
    if (input.source === input.target) throw new ApiError(400, 'invalid_request', 'Choose two different branches.')
    return c.json(await openPull(c.var.auth, repository, integration, input), 201)
  })

  /** What was done from Sprout, for looking back. */
  .get('/actions', async (c) => {
    requireSession(c.var.auth)
    const everyone = c.req.query('scope') === 'workspace'
    if (everyone && c.var.auth.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only workspace owners can do this.')
    return c.json(await listActions(db, c.var.auth, everyone))
  })

  /** The host accounts Sprout knows as this person's, by which their pull requests are recognised. */
  .get('/account', async (c) => {
    const accounts = await accountsOf(c.var.auth.user.id)
    return c.json({ hasAccount: accounts.length > 0, accounts })
  })

  /** The one at an address of the host, for opening it by pasting that. */
  .get('/find', async (c) => {
    const found = await findByUrl(c.var.auth, c.req.query('url') ?? '')
    if (!found) throw notFound('Pull request')
    return c.json(found)
  })

  .get('/:id', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    if (found.pull.syncedAt) return c.json(await showPull(c.var.auth, found))
    // Finished ones are only read in full once someone opens them. What is known already will do if that fails.
    countRead(c)
    const pull = await syncPullRequest(found.repository, found.pull.number).catch((error: unknown) => {
      if (!(error instanceof ProviderError)) throw error
      return null
    })
    return c.json(await showPull(c.var.auth, pull ? { ...found, pull } : found))
  })

  /** Reads it again now, rather than when the host next says that it changed. */
  .post('/:id/sync', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const pull = await syncPullRequest(found.repository, found.pull.number).catch(readingFailed)
    if (!pull) throw notFound('Pull request')
    return c.json(await showPull(c.var.auth, { ...found, pull }))
  })

  .get('/:id/conversation', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const conversation = await readConversation(found).catch(readingFailed)
    return c.json(await markAgentReviews(conversation, found.repository.id, found.pull.number))
  })

  .get('/:id/checks', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await readChecks(found).catch(readingFailed))
  })

  .get('/:id/files', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await showFiles(found, c.var.auth.user.id).catch(readingFailed))
  })

  /** A whole file, for showing more around a change. */
  .get('/:id/files/contents', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const contents = await readFile(found, c.req.query('path') ?? '', c.req.query('sha') ?? '').catch(readingFailed)
    return c.json({ contents })
  })

  /** The guide a model wrote, if there is one, and how it stands. Never starts one. */
  .get('/:id/guide', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await readGuidePage(found).catch(readingFailed))
  })

  /**
   * Has one written, which goes on after the answer. The page sends this when it is opened and `isDue`, and with
   * `again` when someone presses the button. It costs the workspace money, so not with an API token.
   */
  .post('/:id/guide', jsonBody(z.object({ again: z.boolean().default(false) })), async (c) => {
    requireSession(c.var.auth)
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    countAttempt(c, LIMITS.writeGuidePerUser, c.var.auth.user.id)
    return c.json(await startGuide(c.var.auth, found, c.req.valid('json').again).catch(readingFailed))
  })

  /** What the person asking may do, with their own account. Asked each time, and never kept. */
  .get('/:id/abilities', async (c) => {
    requireSession(c.var.auth)
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    return c.json(await showAbilities(c.var.auth, found))
  })

  /** Whom to ask for a review, and which labels there are. */
  .get('/:id/choices', async (c) => {
    requireSession(c.var.auth)
    const { repository, integration } = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    const code = findProvider(integration.provider).code!
    return c.json(await readAsActor(c.var.auth, integration, repository, (actor) => code.choices(actor, repository)))
  })

  .put('/:id/account', jsonBody(z.object({ connectionId: z.uuid() })), async (c) => {
    requireSession(c.var.auth)
    await chooseAccount(c.var.auth, await findPull(c.var.auth, c.req.param('id')), c.req.valid('json').connectionId)
    return c.body(null, 204)
  })

  /** Does one thing at the host, as the person themselves. */
  .post('/:id/actions', jsonBody(actionBody), async (c) => {
    requireSession(c.var.auth)
    const found = await findPull(c.var.auth, c.req.param('id'))
    countAttempt(c, LIMITS.pullRequestActionPerUser, c.var.auth.user.id)
    const { pull, ...result } = await act(c.var.auth, found, c.req.valid('json'))
    return c.json({ ...result, pullRequest: await showPull(c.var.auth, { ...found, pull }) })
  })

  /** What became of a merge that was still going on. */
  .get('/:id/actions/:actionId', async (c) => {
    requireSession(c.var.auth)
    const found = await findPull(c.var.auth, c.req.param('id'))
    countRead(c)
    if (!z.uuid().safeParse(c.req.param('actionId')).success) throw notFound('Action')
    const { pull, ...result } = await followUp(c.var.auth, found, c.req.param('actionId'))
    return c.json({ ...result, pullRequest: await showPull(c.var.auth, { ...found, pull }) })
  })

  .put('/:id/reviewed', jsonBody(reviewedBody), async (c) => {
    requireSession(c.var.auth)
    const { pull } = await findPull(c.var.auth, c.req.param('id'))
    const { path, hash, reviewed } = c.req.valid('json')
    const userId = c.var.auth.user.id
    if (reviewed) {
      await db
        .insert(pullRequestReviewed)
        .values({ userId, pullRequestId: pull.id, path, patchHash: hash })
        .onConflictDoUpdate({
          target: [pullRequestReviewed.userId, pullRequestReviewed.pullRequestId, pullRequestReviewed.path],
          set: { patchHash: hash },
        })
    } else {
      await db
        .delete(pullRequestReviewed)
        .where(and(eq(pullRequestReviewed.userId, userId), eq(pullRequestReviewed.pullRequestId, pull.id), eq(pullRequestReviewed.path, path)))
    }
    return c.body(null, 204)
  })

  .put('/:id/issues/:key', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    await linkIssue(found.pull.id, (await findIssue(c, c.req.param('key'))).id)
    return c.json(await showPull(c.var.auth, found))
  })

  .delete('/:id/issues/:key', async (c) => {
    const found = await findPull(c.var.auth, c.req.param('id'))
    if (!(await unlinkIssue(found.pull.id, (await findIssue(c, c.req.param('key'))).id))) throw notFound('Link')
    return c.json(await showPull(c.var.auth, found))
  })
