/**
 * The copy of one workspace: its rows, how far they go, and what was changed here on top of them. Whoever reads
 * it is told once for each step, when all of it is done.
 */
import { type Layer, type PendingText, emptyOverlay, layOver, textsOf } from './pending'
import { type AllRows, type AnyRow, type Changes, ENTITIES, type Entity, type Position, type Rows, SCHEMA, type Everything, forEntities } from './rows'
import { share } from './share'
import { createTables } from './tables'

export interface RowChange {
  id: string
  /** Undefined if there was none. */
  before: AnyRow | undefined
  /** Undefined if there is none any more. */
  after: AnyRow | undefined
}

/** What an answer did to the copy. */
export interface Applied {
  /** Null if it replaced everything. */
  from: number | null
  to: number
  /** Everything the answer names, also where the row looks as it did. */
  changed: Record<Entity, RowChange[]>
  /** Something about the runs of agents changed. */
  hasRuns: boolean
}

export type Copy = ReturnType<typeof createCopy>

export function createCopy() {
  const tables = createTables()
  let position: Position | null = null
  let layers: Layer[] = []
  let overlay = emptyOverlay()
  let texts = new Map<string, PendingText>()
  /** Counts what happens, to tell what was asked before and after something else. */
  let clock = 0
  const realIds = new Map<string, string>()
  const listeners = new Set<() => void>()
  const watchers = new Set<(entity: Entity, id: string) => void>()

  const real = (id: string) => realIds.get(id) ?? id
  const touch = (entity: Entity, id: string) => {
    for (const watcher of watchers) watcher(entity, id)
  }

  /** Lays what is pending on the rows as they are now, and tells the readers. */
  function finish() {
    const before = overlay
    overlay = layOver(layers, tables.get, before, real)
    for (const entity of ENTITIES) {
      for (const [id, row] of overlay[entity]) if (!before[entity].has(id) || before[entity].get(id) !== row) touch(entity, id)
      for (const id of before[entity].keys()) if (!overlay[entity].has(id)) touch(entity, id)
    }
    const written = textsOf(layers)
    for (const [id, text] of written) written.set(id, share(texts.get(id), text))
    texts = written
    for (const listener of listeners) listener()
  }

  /** Drops what the rows have by now. `asked`: when the answer was asked for that they come from. */
  function settle(asked?: number) {
    layers = layers.filter(({ answer }) => {
      if (!answer || !position) return true
      const isReached = answer.version !== null && answer.epoch === position.epoch && answer.version <= position.version
      // Whatever was asked for after a change was made has it, also if versions have started anew since.
      return !isReached && !(asked !== undefined && answer.at < asked)
    })
  }

  function write(rows: Partial<AllRows>, deleted: Partial<Record<Entity, string[]>>): Applied['changed'] {
    const changed = forEntities((): RowChange[] => [])
    for (const entity of ENTITIES) {
      const gone = new Set(deleted[entity])
      // Those of a deleted repository are not mentioned.
      if (entity === 'pull' && deleted.repository?.length) {
        for (const { id, repositoryId } of tables.all('pull')) if (deleted.repository.includes(repositoryId)) gone.add(id)
      }
      const written: AnyRow[] = []
      for (const row of rows[entity] ?? []) {
        gone.delete(row.id)
        const before = tables.get(entity, row.id)
        const after = share(before, row)
        changed[entity].push({ id: row.id, before, after })
        if (after !== before) written.push(after)
      }
      const removed: string[] = []
      for (const id of gone) {
        const before = tables.get(entity, id)
        changed[entity].push({ id, before, after: undefined })
        if (before) removed.push(id)
      }
      tables.write(entity, written, removed)
      for (const { id } of written) touch(entity, id)
      for (const id of removed) touch(entity, id)
    }
    return changed
  }

  return {
    /** Null until there is something to show. */
    position: () => position,
    /** A moment on the copy's own clock. */
    tick: () => ++clock,
    real,

    get<E extends Entity>(entity: E, id: string) {
      return (overlay[entity].has(id) ? overlay[entity].get(id) : tables.get(entity, id)) as Rows[E] | undefined
    },
    *all<E extends Entity>(entity: E): Generator<Rows[E]> {
      const changed = overlay[entity]
      if (changed.size === 0) return yield* tables.all(entity)
      for (const row of tables.all(entity)) if (!changed.has(row.id)) yield row
      for (const row of changed.values()) if (row) yield row as Rows[E]
    },
    /** Whether the API has said that there is one, apart from what was done here. */
    isCopied: (entity: Entity, id: string) => tables.get(entity, id) !== undefined,
    textOf: (issueId: string) => texts.get(issueId),
    /** Whether something changed here that the API has not answered yet. */
    isSaving: () => layers.some(({ answer }) => answer === null),
    /** Whether something changed here that the API has made and the rows lack. */
    isWaiting: () => layers.some(({ answer }) => answer !== null),
    isBeingCreated: (issueId: string) => layers.some(({ creation, answer }) => creation?.id === issueId && !answer),

    /** Everything as the API sent it, without what is pending. */
    everything: (): Everything | null =>
      position && { ...position, schema: SCHEMA, rows: forEntities((entity) => [...tables.all(entity)]) as AllRows },

    /** `asked`: when it was asked for. Left out for what was saved earlier. */
    replace({ version, epoch, rows }: Pick<Everything, 'version' | 'epoch' | 'rows'>, asked?: number): Applied {
      const deleted = forEntities((entity) => {
        const kept = new Set(rows[entity]?.map(({ id }) => id))
        return [...tables.all(entity)].map(({ id }) => id).filter((id) => !kept.has(id))
      })
      const changed = write(rows, deleted)
      position = { version, epoch }
      settle(asked)
      finish()
      return { from: null, to: version, changed, hasRuns: true }
    },

    /**
     * `old`: there was nothing new in it. `gap`: something before it is missing. `asked`: when it was asked for,
     * or left out if it came by itself.
     */
    apply({ from, to, rows = {}, deleted = {}, touched }: Changes, asked?: number): Applied | 'old' | 'gap' {
      if (!position || from > position.version) return 'gap'
      if (to <= position.version) {
        const before = layers.length
        settle(asked)
        if (layers.length !== before) finish()
        return 'old'
      }
      const known = position.version
      const changed = write(rows, deleted)
      position = { ...position, version: to }
      settle(asked)
      finish()
      return { from: known, to, changed, hasRuns: (touched?.run?.length ?? 0) > 0 }
    },

    /** Shows a change until it is taken back, or the rows have it. */
    show(change: Omit<Layer, 'answer'>): Layer {
      const layer: Layer = { ...change, answer: null }
      layers = [...layers, layer]
      finish()
      return layer
    },
    /**
     * The API has made it. `better` is what it says about it. The rest of an issue has been read again by then,
     * so its text goes. Returns whether the rows still lack it.
     */
    keep(layer: Layer, version: number | null, better: Pick<Partial<Layer>, 'effects' | 'creation'> = {}) {
      Object.assign(layer, better, { text: undefined, answer: { version, epoch: position?.epoch, at: ++clock } })
      settle()
      finish()
      return layers.includes(layer)
    },
    takeBack(layer: Layer) {
      layers = layers.filter((other) => other !== layer)
      finish()
    },
    /** Something that was shown with an id made here has this one. */
    rename: (id: string, to: string) => void realIds.set(id, to),

    /** Tells once after each step. */
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Tells of each row that a step changes, before `subscribe` does. */
    watch(watcher: (entity: Entity, id: string) => void) {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },
  }
}
