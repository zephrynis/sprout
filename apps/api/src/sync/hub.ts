/**
 * Tells open web apps what changed in their workspace. Postgres says which one changed. It is then read once, and
 * everyone who has it open gets the part that is for them.
 *
 * Each API process does this for its own streams, and needs to know nothing of the others.
 */
import { inArray } from 'drizzle-orm'
import pg from 'pg'
import { db } from '../db/client.ts'
import { sessions, syncHeads } from '../db/schema.ts'
import { type Change, type Gone, type Point, RESET, type Reset, checkSessions, readBatch, readChange, showBatch, snapshot } from './changes.ts'
import type { Person } from './entities.ts'

/** For notifications that got lost, or that a pooler keeps from arriving. */
const COMPARE_EVERY = 15_000
const PING_EVERY = 20_000
/** Sessions are looked at with every change, and this often where nothing changes. */
const CHECK_EVERY = 60_000
const LISTEN_AGAIN_AFTER = 2_000
/** One that is this far behind does not read. It connects again and catches up. */
const MAX_WAITING = 50
const MAX_STREAMS_PER_PERSON = 30

export type Message = { event: 'change'; data: Change } | { event: 'reset'; data: Reset } | { event: 'gone'; data: { reason: Gone } } | { event: 'ping'; data: { version: number } }

interface Watcher {
  person: Person
  sessionId: string
  version: number
  send: (message: Message) => Promise<void>
  /** Called once, after the last message. */
  end: () => void
  waiting: number
  isOver: boolean
}

interface Room {
  /** Everything up to here was sent. No watcher is behind it, though one that came later can be ahead. */
  version: number
  epoch: string
  watchers: Set<Watcher>
  /** Those who are still catching up. */
  joining: number
  /** Reads of one workspace follow each other. */
  busy: Promise<unknown>
  isDue: boolean
  checkedAt: number
}

const rooms = new Map<string, Room>()
let listener: pg.Client | null = null
let timers: NodeJS.Timeout[] = []
let isStopped = false

function deliver(watcher: Watcher, message: Message) {
  if (watcher.waiting >= MAX_WAITING) return leave(watcher)
  watcher.waiting++
  watcher.send(message).then(
    () => watcher.waiting--,
    () => leave(watcher),
  )
}

function leave(watcher: Watcher) {
  if (watcher.isOver) return
  watcher.isOver = true
  const room = rooms.get(watcher.person.workspaceId)
  room?.watchers.delete(watcher)
  closeIfEmpty(watcher.person.workspaceId)
  watcher.end()
}

function closeIfEmpty(workspaceId: string) {
  const room = rooms.get(workspaceId)
  if (room?.watchers.size === 0 && room.joining === 0) rooms.delete(workspaceId)
}

function dismiss(watcher: Watcher, message: Message) {
  deliver(watcher, message)
  leave(watcher)
}

/** Reads what is new in a workspace and sends it. Also when nothing is, to look at the sessions. */
async function pump(workspaceId: string, room: Room) {
  room.isDue = false
  const watchers = [...room.watchers]
  if (watchers.length === 0) return
  const { batch, check } = await snapshot(async (tx) => ({
    batch: await readBatch(tx, workspaceId, room.version),
    check: await checkSessions(tx, workspaceId, watchers.map(({ sessionId, person }) => ({ sessionId, userId: person.userId }))),
  }))
  room.checkedAt = Date.now()
  const canTell = batch !== null && batch.epoch === room.epoch
  for (const watcher of watchers) {
    const now = check({ sessionId: watcher.sessionId, userId: watcher.person.userId })
    if ('gone' in now) {
      dismiss(watcher, { event: 'gone', data: { reason: now.gone } })
      continue
    }
    if (!canTell) {
      dismiss(watcher, { event: 'reset', data: RESET })
      continue
    }
    if (batch.to <= watcher.version) continue
    const change = showBatch(batch, now.viewer, watcher.version)
    if ('reset' in change) {
      dismiss(watcher, { event: 'reset', data: change })
      continue
    }
    deliver(watcher, { event: 'change', data: change })
    watcher.version = batch.to
  }
  if (canTell) room.version = batch.to
}

function queue<T>(room: Room, work: () => Promise<T>) {
  const done = room.busy.then(work)
  room.busy = done.catch(() => {})
  return done
}

function pumpSoon(workspaceId: string) {
  const room = rooms.get(workspaceId)
  // One that is waiting will read this change, too.
  if (!room || room.isDue) return
  room.isDue = true
  queue(room, () => pump(workspaceId, room)).catch((error: unknown) => {
    room.isDue = false
    console.error('Reading what changed in a workspace failed:', error)
  })
}

async function compare() {
  if (rooms.size === 0) return
  const heads = await db
    .select({ workspaceId: syncHeads.workspaceId, version: syncHeads.version, epoch: syncHeads.epoch })
    .from(syncHeads)
    .where(inArray(syncHeads.workspaceId, [...rooms.keys()]))
  for (const [workspaceId, room] of rooms) {
    const head = heads.find((one) => one.workspaceId === workspaceId)
    if (head?.version !== room.version || head.epoch !== room.epoch || room.checkedAt < Date.now() - CHECK_EVERY) pumpSoon(workspaceId)
  }
}

/** Someone who has Sprout open is active, although the page makes no requests. */
async function markActive() {
  const ids = [...rooms.values()].flatMap(({ watchers }) => [...watchers].map(({ sessionId }) => sessionId))
  if (ids.length > 0) await db.update(sessions).set({ lastActiveAt: new Date() }).where(inArray(sessions.id, ids))
}

function listen() {
  if (listener || isStopped) return
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true })
  listener = client
  const lost = (error?: unknown) => {
    if (listener !== client) return
    listener = null
    if (error) console.error('Lost the connection that says what changed:', error)
    void client.end().catch(() => {})
    if (!isStopped) setTimeout(listen, LISTEN_AGAIN_AFTER).unref()
  }
  client.on('error', lost)
  client.on('end', () => lost())
  client.on('notification', ({ payload }) => payload && pumpSoon(payload))
  client
    .connect()
    .then(() => client.query('listen sprout_sync'))
    // For what was said while nobody listened.
    .then(() => compare())
    .catch(lost)
}

function start() {
  if (timers.length > 0) return
  listen()
  const every = (ms: number, run: () => void) => setInterval(run, ms).unref()
  timers = [
    every(COMPARE_EVERY, () => void compare().catch((error: unknown) => console.error('Comparing versions failed:', error))),
    every(CHECK_EVERY, () => void markActive().catch((error: unknown) => console.error('Saving who is active failed:', error))),
    every(PING_EVERY, () => {
      for (const room of rooms.values()) for (const watcher of room.watchers) deliver(watcher, { event: 'ping', data: { version: watcher.version } })
    }),
  ]
}

const streamsOf = (userId: string) => [...rooms.values()].reduce((sum, { watchers }) => sum + [...watchers].filter(({ person }) => person.userId === userId).length, 0)

/** Whether this process is about to end. */
export const isClosing = () => isStopped

export const hasTooManyStreams = (userId: string) => streamsOf(userId) >= MAX_STREAMS_PER_PERSON

/**
 * Sends what changed since a version, and then whatever changes, until what this returns is called. `end` says that
 * nothing more will come.
 */
export function watch(person: Person, sessionId: string, since: Point, send: Watcher['send'], end: () => void): () => void {
  start()
  const { workspaceId } = person
  const watcher: Watcher = { person, sessionId, version: since.version, send, end, waiting: 0, isOver: false }
  const room = rooms.get(workspaceId) ?? { ...since, watchers: new Set(), joining: 0, busy: Promise.resolve(), isDue: false, checkedAt: Date.now() }
  rooms.set(workspaceId, room)
  room.joining++
  queue(room, async () => {
    const change = await snapshot((tx) => readChange(tx, person, since))
    if (watcher.isOver) return
    if (isStopped) return leave(watcher)
    if (!change) return dismiss(watcher, { event: 'gone', data: { reason: 'left' } })
    if ('reset' in change) return dismiss(watcher, { event: 'reset', data: change })
    // Also if nothing changed, so that the browser hears at once that the stream works.
    deliver(watcher, { event: 'change', data: change })
    watcher.version = change.to
    // Nobody is there who could miss what lies between.
    if (room.watchers.size === 0) Object.assign(room, { version: change.to, epoch: since.epoch })
    room.watchers.add(watcher)
  })
    .catch((error: unknown) => {
      console.error('Catching up with a workspace failed:', error)
      leave(watcher)
    })
    .finally(() => {
      room.joining--
      closeIfEmpty(workspaceId)
    })
  return () => leave(watcher)
}

/** Ends every stream. Browsers connect again, to another instance or to this one once it is back. */
export async function stopStreams() {
  isStopped = true
  for (const timer of timers) clearInterval(timer)
  timers = []
  for (const { watchers } of [...rooms.values()]) for (const watcher of [...watchers]) leave(watcher)
  const client = listener
  listener = null
  await client?.end().catch(() => {})
}
