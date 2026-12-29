/**
 * Follows every workspace the tests use, the way a web app does: with what is said to have changed. After each
 * request, that copy has to equal one that is read from scratch. If it does not, something changed that no trigger
 * noticed.
 */
import assert from 'node:assert/strict'
import { type Change, readAll, readBatch, showBatch, snapshot } from '../sync/changes.ts'
import { ENTITIES, type Person, readViewer } from '../sync/entities.ts'

type Row = { id: string; repositoryId?: string }
type Copy = Map<string, Map<string, Row>>

interface Follower {
  person: Person
  version: number
  copy: Copy
}

const followers = new Map<string, Follower>()

const asJson = <T>(value: unknown): T => JSON.parse(JSON.stringify(value))

function apply(copy: Copy, { rows, deleted }: Change) {
  for (const entity of ENTITIES) {
    const table = copy.get(entity)!
    for (const row of asJson<Row[]>(rows[entity] ?? [])) table.set(row.id, row)
    for (const id of deleted[entity] ?? []) {
      table.delete(id)
      if (entity !== 'repository') continue
      for (const pull of copy.get('pull')!.values()) if (pull.repositoryId === id) copy.get('pull')!.delete(pull.id)
    }
  }
}

const fill = (rows: Record<string, object[]>): Copy =>
  new Map(ENTITIES.map((entity) => [entity, new Map(asJson<Row[]>(rows[entity]).map((row) => [row.id, row]))]))

const plain = (copy: Copy) => Object.fromEntries([...copy].map(([entity, table]) => [entity, Object.fromEntries([...table].sort(([a], [b]) => (a < b ? -1 : 1)))]))

/** Starts following a workspace as someone in it. */
export async function follow(person: Person) {
  const name = `${person.userId}.${person.workspaceId}`
  if (followers.has(name)) return
  const everything = await snapshot((tx) => readAll(tx, person))
  if (everything) followers.set(name, { person, version: everything.version, copy: fill(everything.rows) })
}

/** Brings the copies of a workspace up to date and compares them. */
export async function compareCopies(workspaceId: string, after: string) {
  const here = [...followers.values()].filter(({ person }) => person.workspaceId === workspaceId)
  for (const follower of here) {
    const { person, version, copy } = follower
    // Of one moment, because other requests can be under way.
    const { viewer, batch, fresh } = await snapshot(async (tx) => ({
      viewer: await readViewer(tx, person),
      batch: await readBatch(tx, workspaceId, version),
      fresh: await readAll(tx, person),
    }))
    if (!viewer || !fresh) {
      followers.delete(`${person.userId}.${workspaceId}`)
      continue
    }
    // Several requests at once each get here, and the later ones have been overtaken.
    if (follower.version !== version) continue
    const change = batch && showBatch(batch, viewer)
    if (!change || 'reset' in change) follower.copy = fill(fresh.rows)
    else apply(copy, change)
    follower.version = fresh.version
    assert.deepEqual(plain(follower.copy), plain(fill(fresh.rows)), `What was said to have changed does not lead to what is there now, after ${after}`)
  }
}
