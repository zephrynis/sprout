/** Reads a whole workspace for one viewer, or what changed in it since a version. Each read is of one moment. */
import { and, asc, eq, gt, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { agentRuns, sessions, syncChanges, syncHeads } from '../db/schema.ts'
import { ENTITIES, type Entity, KINDS, type Person, type Reader, SYNC_SCHEMA, type Viewer, readViewer, readViewers, showsRun } from './entities.ts'

/** With more changes than this, reading everything anew is less work for both sides. */
const MAX_CHANGES = 5000

export interface Point {
  epoch: string
  version: number
}

export interface Change {
  from: number
  to: number
  rows: Partial<Record<Entity, object[]>>
  deleted: Partial<Record<Entity, string[]>>
  touched: { run?: string[] }
}

export const RESET = { reset: true, schema: SYNC_SCHEMA } as const
export type Reset = typeof RESET

/** What changed in a workspace, before it is shown to anyone. */
export interface Batch {
  from: number
  to: number
  epoch: string
  /** `userId`: set if only this person may hear of it. */
  changes: { entity: string; id: string; userId: string | null; version: number }[]
  /** Those of them that are still there. */
  loaded: Partial<Record<Entity, Map<string, { id: string }>>>
  /** The runs among them that are still there. Only their ids are ever sent. */
  runs: Map<string, { issueKey: string }>
}

export const snapshot = <T>(read: (tx: Reader) => Promise<T>) =>
  db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' })

export async function readHead(tx: Reader, workspaceId: string) {
  const [head] = await tx.select().from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId))
  return head ?? null
}

/** Null if they are not in the workspace. */
export async function readAll(tx: Reader, person: Person) {
  const viewer = await readViewer(tx, person)
  if (!viewer) return null
  const head = await readHead(tx, viewer.workspaceId)
  if (!head) throw new Error(`Workspace ${viewer.workspaceId} has no version.`)
  const rows = {} as Record<Entity, object[]>
  for (const entity of ENTITIES) {
    const { load, first, show } = KINDS[entity]
    const ids = first ? await first(tx, viewer) : null
    const loaded = ids?.length === 0 ? [] : await load(tx, viewer.workspaceId, ids)
    rows[entity] = loaded.flatMap((one) => show(one, viewer) ?? [])
  }
  return { schema: SYNC_SCHEMA, epoch: head.epoch, version: head.version, rows }
}

/** Null if it cannot be told: the version is older than what was removed or newer than the workspace, or too much changed. */
export async function readBatch(tx: Reader, workspaceId: string, since: number, onlyFor?: string): Promise<Batch | null> {
  const head = await readHead(tx, workspaceId)
  if (!head || since < head.prunedTo || since > head.version) return null
  const batch: Batch = { from: since, to: head.version, epoch: head.epoch, changes: [], loaded: {}, runs: new Map() }
  if (since === head.version) return batch
  const changes = await tx
    .select({ entity: syncChanges.entity, id: syncChanges.entityId, userId: syncChanges.userId, version: syncChanges.version, deleted: syncChanges.deleted })
    .from(syncChanges)
    .where(and(eq(syncChanges.workspaceId, workspaceId), gt(syncChanges.version, since), onlyFor === undefined ? undefined : or(isNull(syncChanges.userId), eq(syncChanges.userId, onlyFor))))
    .orderBy(asc(syncChanges.version))
    .limit(MAX_CHANGES + 1)
  if (changes.length > MAX_CHANGES) return null
  batch.changes = changes
  const runIds = changes.filter(({ entity, deleted }) => entity === 'run' && !deleted).map(({ id }) => id)
  if (runIds.length > 0) {
    const runs = await tx.select({ id: agentRuns.id, issueKey: agentRuns.issueKey }).from(agentRuns).where(inArray(agentRuns.id, runIds))
    batch.runs = new Map(runs.map((run) => [run.id, run]))
  }
  for (const entity of ENTITIES) {
    const ids = changes.filter((change) => change.entity === entity && !change.deleted).map(({ id }) => id)
    if (ids.length > 0) batch.loaded[entity] = new Map((await KINDS[entity].load(tx, workspaceId, ids)).map((one) => [one.id, one]))
  }
  return batch
}

/**
 * The part of a batch that is for one viewer, whose copy is at version `from`. If what they may see is not what it
 * was then, they have to begin anew: rows they lack or must lose have not changed themselves.
 */
export function showBatch({ from: start, to, changes, loaded, runs: known }: Batch, viewer: Viewer, from = start): Change | Reset {
  const change: Change = { from, to, rows: {}, deleted: {}, touched: {} }
  const mine = changes.filter(({ userId, version }) => version > from && (userId === null || userId === viewer.userId))
  if (mine.some(({ entity }) => entity === 'access')) return RESET
  const runs = mine.flatMap(({ entity, id }) => {
    if (entity !== 'run') return []
    // One that was deleted cannot be asked for any more, so its id tells nobody anything.
    const run = known.get(id)
    return (run ? showsRun(run, viewer) : viewer.role !== 'guest') ? [id] : []
  })
  if (runs.length > 0) change.touched.run = runs
  for (const entity of ENTITIES) {
    const rows: object[] = []
    const gone: string[] = []
    for (const { id } of mine.filter((one) => one.entity === entity)) {
      const one = loaded[entity]?.get(id)
      const row = one && KINDS[entity].show(one, viewer)
      if (row) rows.push(row)
      else gone.push(id)
    }
    if (rows.length > 0) change.rows[entity] = rows
    if (gone.length > 0) change.deleted[entity] = gone
  }
  return change
}

/** Null if they are not in the workspace. */
export async function readChange(tx: Reader, person: Person, since: Point): Promise<Change | Reset | null> {
  const viewer = await readViewer(tx, person)
  if (!viewer) return null
  const batch = await readBatch(tx, viewer.workspaceId, since.version, viewer.userId)
  return batch && batch.epoch === since.epoch ? showBatch(batch, viewer) : RESET
}

export type Gone = 'signed_out' | 'left' | 'viewer_changed'

/** Whether sessions may still follow a workspace, and what their people are in it now. */
export async function checkSessions(tx: Reader, workspaceId: string, watching: { sessionId: string; userId: string }[]) {
  const found = await tx
    .select({ id: sessions.id, workspaceId: sessions.workspaceId })
    .from(sessions)
    .where(and(inArray(sessions.id, watching.map(({ sessionId }) => sessionId)), gt(sessions.expiresAt, new Date())))
  const viewers = await readViewers(tx, workspaceId, watching.map(({ userId }) => userId))
  return ({ sessionId, userId }: { sessionId: string; userId: string }): { viewer: Viewer } | { gone: Gone } => {
    const viewer = viewers.get(userId)
    if (!viewer) return { gone: 'left' }
    const session = found.find(({ id }) => id === sessionId)
    if (!session) return { gone: 'signed_out' }
    return session.workspaceId === workspaceId ? { viewer } : { gone: 'viewer_changed' }
  }
}
