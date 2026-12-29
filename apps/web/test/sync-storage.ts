/** As much of IndexedDB as `src/lib/sync/saved.ts` uses, in memory: transactions take turns, and leave nothing behind when they fail. */

type Stores = Map<string, Map<string, unknown>>
type Handler = ((event: unknown) => void) | null

class FakeRequest {
  result: any = undefined
  error: unknown = null
  onsuccess: Handler = null
  onerror: Handler = null
  onupgradeneeded: Handler = null
  onblocked: Handler = null
}

export function createStorage() {
  const databases = new Map<string, { version: number; stores: Stores }>()
  const connections = new Map<string, Set<any>>()
  /** Requests to open and delete wait here for connections in the way of them. */
  const waiting = new Map<string, Promise<unknown>>()
  /** Set to have every write fail, as when there is no space left. */
  const state = { isFull: false }

  const letGo = async (name: string) => {
    for (const connection of connections.get(name) ?? []) connection.onversionchange?.({})
    while ((connections.get(name)?.size ?? 0) > 0) await new Promise((resolve) => setImmediate(resolve))
  }
  const inTurn = (name: string, run: () => Promise<void>) => void waiting.set(name, (waiting.get(name) ?? Promise.resolve()).then(run))

  function connect(name: string) {
    const { stores } = databases.get(name)!
    let last: Promise<void> = Promise.resolve()
    let isClosed = false
    const database: any = {
      onversionchange: null,
      get objectStoreNames() {
        return [...stores.keys()]
      },
      createObjectStore: (store: string) => void stores.set(store, new Map()),
      deleteObjectStore: (store: string) => void stores.delete(store),
      close() {
        if (isClosed) return
        isClosed = true
        // What was begun is still finished.
        void last.then(() => connections.get(name)?.delete(database))
      },
      transaction(_names: string[], mode = 'readonly') {
        if (isClosed) throw new DOMException('Closed.', 'InvalidStateError')
        const transaction: any = { error: null, oncomplete: null, onabort: null }
        const queue: { request: FakeRequest; run: (stores: Stores) => unknown }[] = []
        const ask = (run: (stores: Stores) => unknown) => {
          const request = new FakeRequest()
          queue.push({ request, run })
          return request
        }
        transaction.objectStore = (store: string) => ({
          get: (key: string) => ask((all) => all.get(store)!.get(key)),
          getAll: () => ask((all) => [...all.get(store)!.values()]),
          put: (value: any, key = value.id) => {
            const copy = structuredClone(value)
            return ask((all) => {
              if (state.isFull) throw new DOMException('Full.', 'QuotaExceededError')
              all.get(store)!.set(key, copy)
            })
          },
          delete: (key: string) => ask((all) => void all.get(store)!.delete(key)),
          clear: () => ask((all) => all.get(store)!.clear()),
        })
        const before = lastWrite.get(name) ?? Promise.resolve()
        const run = async () => {
          await before
          await new Promise((resolve) => setImmediate(resolve))
          const draft: Stores = new Map([...stores].map(([store, rows]) => [store, new Map(rows)]))
          for (let next = queue.shift(); next; next = queue.shift()) {
            try {
              next.request.result = structuredClone(next.run(draft))
            } catch (error) {
              transaction.error = error
              next.request.error = error
              next.request.onerror?.({})
              return void transaction.onabort?.({})
            }
            next.request.onsuccess?.({})
            // Whoever waits for the answer may ask for more.
            for (let i = 0; i < 5; i++) await Promise.resolve()
          }
          if (mode === 'readwrite') for (const [store, rows] of draft) stores.set(store, rows)
          transaction.oncomplete?.({})
        }
        last = run()
        if (mode === 'readwrite') lastWrite.set(name, last)
        return transaction
      },
    }
    connections.set(name, (connections.get(name) ?? new Set()).add(database))
    return database
  }
  const lastWrite = new Map<string, Promise<void>>()

  const factory = {
    open(name: string, version: number) {
      const request = new FakeRequest()
      inTurn(name, async () => {
        await Promise.resolve()
        const known = databases.get(name)
        if (known && known.version > version) {
          request.error = new DOMException('Newer.', 'VersionError')
          return void request.onerror?.({})
        }
        const isNew = known?.version !== version
        if (known && isNew) await letGo(name)
        if (!known) databases.set(name, { version, stores: new Map() })
        databases.get(name)!.version = version
        request.result = connect(name)
        if (isNew) request.onupgradeneeded?.({})
        request.onsuccess?.({})
      })
      return request
    },
    deleteDatabase(name: string) {
      const request = new FakeRequest()
      inTurn(name, async () => {
        await letGo(name)
        databases.delete(name)
        request.onsuccess?.({})
      })
      return request
    },
    databases: async () => [...databases].map(([name, { version }]) => ({ name, version })),
  }
  return {
    factory,
    state,
    names: () => [...databases.keys()].sort(),
    rows: (name: string, store: string) => [...(databases.get(name)?.stores.get(store)?.values() ?? [])] as any[],
  }
}
