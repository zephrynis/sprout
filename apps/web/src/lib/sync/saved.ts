/**
 * The copy as it was saved in this browser, one IndexedDB database for each viewer. All of it is only there to
 * show something sooner: whatever goes wrong here, the app works without.
 */
import type { Applied, Copy } from './copy'
import { type AllRows, type AnyRow, ENTITIES, type Everything, type Position, SCHEMA } from './rows'

const PREFIX = 'sprout.sync.'
/** Where it says how far the rows go. */
const STATE = 'state'
const DAY = 24 * 60 * 60_000
const WEEK = 7 * DAY
/** Some browsers never answer when storage is blocked. */
const PATIENCE = 2000
const AT_ONCE = 250

interface SavedState extends Position {
  schema: number
  savedAt: number
}

export interface Saved {
  load: () => Promise<Everything | null>
  /** Saves what an answer did to the copy. */
  write: (applied: Applied, copy: Copy) => void
  /** The API has nothing newer, so what is saved is not getting old. */
  confirm: (position: Position) => void
  /** Nothing is saved from here on. */
  close: () => void
}

/**
 * Other tabs save the same copy. A tab may only add to it what follows on it, or replace all of it, but not by an
 * older one. Which of two epochs is the newer one is only known to a tab that has just read everything, for which
 * `from` is null.
 */
export function whatToWrite(saved: Position | undefined, { from, to, epoch }: { from: number | null; to: number; epoch: string }) {
  if (!saved) return 'everything'
  if (saved.epoch !== epoch) return from === null ? 'everything' : 'nothing'
  if (saved.version >= to) return 'nothing'
  return saved.version === from ? 'step' : 'everything'
}

export const isUsable = (saved: SavedState | undefined, now: number): saved is SavedState =>
  saved !== undefined && saved.schema === SCHEMA && now >= saved.savedAt && now - saved.savedAt < WEEK

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

function open(factory: IDBFactory, viewer: string) {
  const request = factory.open(PREFIX + viewer, SCHEMA)
  request.onupgradeneeded = () => {
    const database = request.result
    for (const name of Array.from(database.objectStoreNames)) database.deleteObjectStore(name)
    database.createObjectStore(STATE)
    for (const entity of ENTITIES) database.createObjectStore(entity, { keyPath: 'id' })
  }
  return done(request)
}

/** A few at a time, so that the page can draw in between. The transaction stays open while something is asked of it. */
function putAll(store: IDBObjectStore, rows: AnyRow[], from = 0) {
  let last: IDBRequest | undefined
  for (const row of rows.slice(from, from + AT_ONCE)) last = store.put(row)
  if (last && from + AT_ONCE < rows.length) last.onsuccess = () => putAll(store, rows, from + AT_ONCE)
}

/**
 * `mayKeep` is asked before anything is written, as someone may have signed out in another tab. `now` is the time.
 * `factory` is undefined in a browser that has none. One that cannot list what there is would also not find it
 * again to delete it, so nothing is kept there.
 */
export function openSaved(viewer: string, { factory, mayKeep, now }: { factory: IDBFactory | undefined; mayKeep: () => boolean; now: () => number }): Saved {
  let isClosed = !factory?.databases
  let database: IDBDatabase | null = null
  function close() {
    isClosed = true
    database?.close()
  }

  const opened = (async () => {
    if (!factory || isClosed) return
    const found = await open(factory, viewer)
    if (isClosed) return found.close()
    database = found
    // Another tab deletes it or needs another shape, and waits for this one to let go.
    found.onversionchange = close
    found.onclose = close
  })().catch(close)

  async function read(): Promise<Everything | null> {
    await opened
    if (!database || isClosed) return null
    const transaction = database.transaction([STATE, ...ENTITIES])
    const rows = ENTITIES.map((entity) => done(transaction.objectStore(entity).getAll()).then((all) => [entity, all]))
    const state: SavedState | undefined = await done(transaction.objectStore(STATE).get(STATE))
    const all = Object.fromEntries(await Promise.all(rows)) as AllRows
    return isUsable(state, now()) ? { version: state.version, epoch: state.epoch, schema: state.schema, rows: all } : null
  }

  async function save({ from, to, changed }: Applied, copy: Copy) {
    const epoch = copy.position()?.epoch
    await opened
    if (!database || isClosed || !epoch || !mayKeep()) return
    const transaction = database.transaction([STATE, ...ENTITIES], 'readwrite')
    const isDone = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
    const state = transaction.objectStore(STATE)
    const known = state.get(STATE)
    known.onsuccess = () => {
      const keep = (position: Position) => state.put({ ...position, schema: SCHEMA, savedAt: now() } satisfies SavedState, STATE)
      const plan = whatToWrite(isUsable(known.result, now()) ? known.result : undefined, { from, to, epoch })
      if (plan === 'step') {
        for (const entity of ENTITIES) {
          const store = transaction.objectStore(entity)
          for (const { id, after } of changed[entity]) {
            if (after) store.put(after)
            else store.delete(id)
          }
        }
        keep({ version: to, epoch })
      } else if (plan === 'everything') {
        const everything = copy.everything()!
        for (const entity of ENTITIES) {
          const store = transaction.objectStore(entity)
          store.clear()
          putAll(store, everything.rows[entity])
        }
        keep({ version: everything.version, epoch: everything.epoch })
      }
    }
    await isDone
  }

  async function renew({ version, epoch }: Position) {
    await opened
    if (!database || isClosed) return
    const state = database.transaction(STATE, 'readwrite').objectStore(STATE)
    const known: SavedState | undefined = await done(state.get(STATE))
    if (!isUsable(known, now()) || known.version !== version || known.epoch !== epoch || now() - known.savedAt < DAY) return
    await done(state.put({ ...known, savedAt: now() }, STATE))
  }

  return {
    load: () => Promise.race([read().catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, PATIENCE, null))]),
    // What failed once, such as for want of space, would fail again and again.
    write: (applied, copy) => void save(applied, copy).catch(close),
    confirm: (position) => void renew(position).catch(close),
    close,
  }
}

/** Deletes the copies of all viewers that are meant. */
export async function deleteSaved(factory: IDBFactory | undefined, isMeant: (viewer: string) => boolean) {
  try {
    const viewers = ((await factory?.databases?.()) ?? []).flatMap(({ name }) => (name?.startsWith(PREFIX) ? name.slice(PREFIX.length) : []))
    await Promise.all(viewers.filter(isMeant).map((viewer) => done(factory!.deleteDatabase(PREFIX + viewer))))
  } catch {
    // There is nothing where nothing can be deleted.
  }
}
