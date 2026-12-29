/** What the tests of `src/lib/sync` share: its modules, rows to fill a workspace with, and a clock that is moved by hand. */
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))

/** Loads modules as the app does. Close it once all tests are done. */
export async function openModules() {
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': `${root}src` } },
  })
  return { load: (path: string) => vite.ssrLoadModule(`/src/lib/${path}`), close: () => vite.close() }
}

/** A day in January, as the API writes it. */
export const day = (date: number) => new Date(Date.UTC(2026, 0, date)).toISOString()

export const team = (id: string, more = {}) => ({ id, name: `Team ${id}`, key: id.toUpperCase(), icon: 'flag', color: '#000', closeOnMerge: false, nextIssueNumber: 1, joined: true, memberIds: [], createdAt: day(1), ...more })
export const status = (id: string, more = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1).replace('_', ' '), category: id, position: 0, ...more })
export const label = (id: string, more = {}) => ({ id, name: `Label ${id}`, ...more })
export const member = (id: string, more = {}) => ({ id, name: `Member ${id}`, email: `${id}@example.com`, username: `member.${id}`, jobTitle: null, avatarUrl: null, role: 'member', joinedAt: day(1), ...more })
export const project = (id: string, more = {}) => ({ id, name: `Project ${id}`, description: '', status: 'planned', targetDate: null, publicSince: null, createdAt: day(1), lead: null, teamIds: [], ...more })
export const doc = (id: string, more = {}) => ({ id, teamId: 'eng', title: `Doc ${id}`, createdById: 'ada', updatedById: 'ada', createdAt: day(1), updatedAt: day(1), ...more })
/** Its status is the one named like the category, unless `more` says otherwise. */
export const issue = (id: string, more: { status?: string } & Record<string, unknown> = {}) => ({
  id, key: `ENG-${id}`, teamId: 'eng', title: `Issue ${id}`, status: 'todo', statusId: more.status ?? 'todo', priority: 'none', assigneeId: null, projectId: null, parentId: null, deadline: null, labelIds: [], createdAt: day(1), updatedAt: day(1), ...more,
})
export const repository = (id: string, more = {}) => ({
  id, name: `acme/${id}`, url: null, private: false, defaultBranch: 'main', connectionId: 'connection', integration: { id: 'github', name: 'GitHub', provider: 'github' }, isRead: true, error: null, ...more,
})
export const pull = (id: string, more = {}) => ({
  id, repositoryId: 'web', number: 1, title: `Pull ${id}`, url: null, state: 'open', author: null, reviewers: [], additions: 1, deletions: 1, coreAdditions: 1, coreDeletions: 1, reviewState: 'none', checksState: 'none', autoMerge: false, labels: [], openedAt: day(1), updatedAt: day(1), issueIds: [], ...more,
})
export const news = (id: string, more = {}) => ({ id, type: 'assignment', read: false, createdAt: day(1), issueId: '1', eventId: 'event', actor: { id: 'ada', name: 'Ada' }, agentRunId: null, isReply: false, target: null, excerpt: null, ...more })

const NONE = { team: [], status: ['backlog', 'todo', 'in_progress', 'done'].map((id) => status(id)), label: [], member: [], project: [], doc: [], issue: [], repository: [], pull: [], notification: [] }
export const everything = (rows: Record<string, unknown[]> = {}, { version = 10, epoch = 'first', schema = 2 } = {}) => ({ schema, epoch, version, rows: { ...NONE, ...rows } })

/** Lets everything run that does not wait for time to pass. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

export function createClock() {
  let time = Date.UTC(2026, 0, 31)
  let timers: { at: number; run: () => void }[] = []
  return {
    now: () => time,
    after(ms: number, run: () => void) {
      const timer = { at: time + ms, run }
      timers.push(timer)
      return () => void (timers = timers.filter((other) => other !== timer))
    },
    /** Moves on, and runs whatever is due on the way at its own time. */
    async pass(ms: number) {
      const until = time + ms
      for (;;) {
        await settle()
        const [next] = timers.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)
        if (!next) break
        time = Math.max(time, next.at)
        timers = timers.filter((other) => other !== next)
        next.run()
      }
      time = until
    },
    waiting: () => timers.length,
  }
}

/** A promise that is kept or broken from outside. */
export function promise<T>() {
  let keep!: (value: T) => void
  let fail!: (error: unknown) => void
  const kept = new Promise<T>((resolve, reject) => {
    keep = resolve
    fail = reject
  })
  return { kept, keep, fail }
}

/** Always the same numbers from 0 to 1, so that a failure can be repeated. */
export function createRandom(seed: number) {
  let state = seed
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
  return { next, below: (limit: number) => Math.floor(next() * limit), one: <T>(items: T[]) => items[Math.floor(next() * items.length)] }
}
