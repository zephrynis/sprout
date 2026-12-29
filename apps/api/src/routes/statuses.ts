import { asc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { type AppEnv, requireOwner } from '../auth.ts'
import type { Transaction } from '../connections/lock.ts'
import { type Database, db } from '../db/client.ts'
import { issueStatus, issueStatuses, issues } from '../db/schema.ts'
import { ApiError, jsonBody, notFound } from '../http.ts'
import { lockHierarchy } from '../issue-changes.ts'
import { isUniqueViolation } from './auth.ts'

export const STATUS_CATEGORIES = issueStatus.enumValues

const name = z.string().trim().min(1).max(60)
const category = z.enum(STATUS_CATEGORIES)
const createBody = z.object({ name, category })
const updateBody = z.object({ name, category, position: z.number().int().nonnegative() }).partial()

const columns = {
  id: issueStatuses.id,
  name: issueStatuses.name,
  category: issueStatuses.category,
  position: issueStatuses.position,
}

const statusesOf = (database: Database, workspaceId: string) =>
  database
    .select(columns)
    .from(issueStatuses)
    .where(eq(issueStatuses.workspaceId, workspaceId))
    .orderBy(asc(issueStatuses.category), asc(issueStatuses.position), asc(issueStatuses.id))

/** Whoever changes the statuses waits here for the others who do, and for the issues that are being moved to one. */
async function lockStatuses(tx: Transaction, workspaceId: string, id: string) {
  await lockHierarchy(tx, workspaceId)
  const all = await statusesOf(tx, workspaceId).for('update')
  const status = all.find((one) => one.id === id)
  if (!status) throw notFound('Status')
  const inCategory = (category: string) => all.filter((one) => one.category === category && one !== status)
  /** The first other one of its category, which cannot do without. */
  const requireOther = () => {
    const [other] = inCategory(status.category)
    if (!other) throw new ApiError(409, 'last_status', 'This is the only status in its category. Add another one there first.')
    return other
  }
  return { status, inCategory, requireOther }
}

const nameTaken = () => new ApiError(409, 'name_taken', 'A status with this name already exists.')

/** The statuses that the workspace's issues can have. Members see them, and owners decide on them. */
export const statusRoutes = new Hono<AppEnv>()
  .get('/', async (c) => c.json(await statusesOf(db, c.var.auth.workspace.id)))

  /** Adds a status at the end of its category. */
  .post('/', requireOwner, jsonBody(createBody), async (c) => {
    const { category, name } = c.req.valid('json')
    const workspaceId = c.var.auth.workspace.id
    const [status] = await db
      .insert(issueStatuses)
      .values({
        workspaceId,
        category,
        name,
        position: sql`(select coalesce(max(position) + 1, 0) from issue_statuses where workspace_id = ${workspaceId} and category = ${category})`,
      })
      .onConflictDoNothing()
      .returning(columns)
    if (!status) throw nameTaken()
    return c.json(status, 201)
  })

  /**
   * Renames a status, or moves it to another category, or another place in one, counted from 0. Its issues go along,
   * and as they keep their status, nothing is said about it in their history.
   */
  .patch('/:id', requireOwner, jsonBody(updateBody), async (c) => {
    const { name, position, ...input } = c.req.valid('json')
    try {
      await db.transaction(async (tx) => {
        const { status, inCategory, requireOther } = await lockStatuses(tx, c.var.auth.workspace.id, c.req.param('id'))
        const { category = status.category } = input
        const isMoved = category !== status.category
        if (isMoved) requireOther()
        await tx.update(issueStatuses).set({ name, category }).where(eq(issueStatuses.id, status.id))
        if (isMoved) await tx.update(issues).set({ status: category }).where(eq(issues.statusId, status.id))
        if (!isMoved && position === undefined) return
        const others = inCategory(category)
        for (const [index, { id }] of others.toSpliced(position ?? others.length, 0, status).entries()) {
          await tx.update(issueStatuses).set({ position: index }).where(eq(issueStatuses.id, id))
        }
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken()
      throw error
    }
    return c.body(null, 204)
  })

  /** Deletes a status. Its issues move to the first other one of the category. */
  .delete('/:id', requireOwner, async (c) => {
    const { workspace, user } = c.var.auth
    await db.transaction(async (tx) => {
      const { status, requireOther } = await lockStatuses(tx, workspace.id, c.req.param('id'))
      const next = requireOther()
      await tx.execute(sql`
        with moved as (update issues set status_id = ${next.id}, updated_at = now() where status_id = ${status.id} returning id)
        insert into issue_events (issue_id, type, actor_id, target) select id, 'status_changed', ${user.id}, ${next.name} from moved
      `)
      await tx.delete(issueStatuses).where(eq(issueStatuses.id, status.id))
    })
    return c.body(null, 204)
  })
