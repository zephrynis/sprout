/** Where the engine meets the browser and the API: the one of this page, for whoever is signed in. */
import { onlineManager } from '@tanstack/react-query'
import { hasDraft } from '@/lib/has-draft'
import { ApiError, ConnectionError, request } from '@/lib/api/client'
import { issueQuery, sessionQuery } from '@/lib/api/queries'
import { queryClient } from '@/lib/query-client'
import { randomId } from '@/lib/random-id'
import { SPROUT_DARK, currentTheme, showTheme } from '@/lib/theme'
import { type Details, type Send, createChanges } from './changes'
import { createCopy } from './copy'
import { type Outside, createEngine } from './engine'
import { type Running, followSession } from './follow'
import { createLastSession } from './last-session'
import { type Changes, type Everything, type Position, type Reset, SCHEMA } from './rows'
import { deleteSaved, openSaved } from './saved'
import { hasNewRole, readAgain } from './stale'
import { createViews } from './views'

const PATIENCE = 30_000
/** Everything can be a lot over a slow connection. */
const LONG_PATIENCE = 180_000

const lastSession = createLastSession(() => window.localStorage)

/** Reading the property already fails where storage is blocked. */
function findStorage() {
  try {
    return window.indexedDB
  } catch {
    return undefined
  }
}

/** Without any network, a computer still reaches what runs on it. */
const isLocal = /^(localhost|127\..+|\[::1\])$/.test(window.location.hostname)
/** Not `navigator.onLine`, which some browsers have wrong from the start. */
const isOnline = () => onlineManager.isOnline() || isLocal
const after: Outside['after'] = (ms, run) => {
  const timer = window.setTimeout(run, ms)
  return () => window.clearTimeout(timer)
}

const LOAD_AGAIN_AFTER = 60_000

const isTyping = () =>
  document.activeElement?.matches('input, textarea, [contenteditable="true"]') ||
  hasDraft() ||
  document.querySelector('[role="dialog"]') !== null ||
  [...document.querySelectorAll<HTMLTextAreaElement>('form textarea')].some(({ value }) => value !== '')

/** Loads the page anew, unless that would lose what is being typed. If it brings back the same page, it is still being updated, so not again at once. */
function loadAnew() {
  if (isTyping()) return false
  const key = 'sprout.sync.loaded-anew'
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(key)) < LOAD_AGAIN_AFTER) return false
    window.sessionStorage.setItem(key, String(Date.now()))
  } catch {
    return false
  }
  window.location.reload()
  return true
}

const details: Details = {
  async hold(key) {
    const { queryKey } = issueQuery(key)
    const state = queryClient.getQueryState(queryKey)
    const wasReading = state !== undefined && (state.fetchStatus !== 'idle' || state.isInvalidated)
    await queryClient.cancelQueries({ queryKey, exact: true })
    return (issue) => {
      queryClient.setQueryData(queryKey, issue)
      // Someone else may have changed it as well, and the answer be from before that.
      if (wasReading) void queryClient.invalidateQueries({ queryKey, exact: true })
    }
  },
  forget: (key) => queryClient.removeQueries({ queryKey: issueQuery(key).queryKey, exact: true }),
}

let raiseDoubt = () => {}

function create(viewer: string, tell: () => void): Running {
  const headers = { 'X-Sprout-Viewer': viewer }
  const [me] = viewer.split('.')
  const at = ({ version, epoch }: Position) => ({ since: String(version), epoch, schema: String(SCHEMA) })
  const read = <T>(path: string, signal: AbortSignal, patience: number) =>
    request<T>('GET', path, undefined, headers, { signal: AbortSignal.any([signal, AbortSignal.timeout(patience)]) })

  const copy = createCopy()
  const views = createViews(copy)
  let wasSaving = false
  let lastTheme: unknown
  function onChange() {
    const isSaving = copy.isSaving()
    const theme = copy.get('preferences', me)?.theme ?? SPROUT_DARK
    // The copy can be older than what the page shows, unless its theme is being changed here, or goes back because that was refused.
    const isSettled = !engine.isBehind() || ((isSaving || wasSaving) && theme !== lastTheme)
    // Requests of whoever was signed in before can still end, and in the background another tab may know better.
    if (isSettled && !document.hidden && sync.running()?.copy === copy && theme !== currentTheme.get()) showTheme(theme)
    wasSaving = isSaving
    lastTheme = theme
    tell()
  }
  let wasLive = false
  function onStatus() {
    const { isLive } = engine.status()
    if (isLive && !wasLive) void queryClient.refetchQueries({ type: 'active', predicate: ({ state }) => state.status === 'error' }, { cancelRefetch: false })
    wasLive = isLive
    onChange()
  }
  copy.subscribe(onChange)
  const saved = openSaved(viewer, { factory: findStorage(), now: Date.now, mayKeep: () => lastSession.recall()?.user.id === me })
  const engine = createEngine(copy, saved, {
    readChanges: (since, signal) => read<Changes | Reset>(`/sync/changes?${new URLSearchParams(at(since))}`, signal, PATIENCE),
    readEverything: (signal) => read<Everything>('/sync/bootstrap', signal, LONG_PATIENCE),
    openStream(since, { onEvent, onError }) {
      const source = new EventSource(`/api/sync/stream?${new URLSearchParams({ ...at(since), viewer })}`)
      for (const name of ['change', 'reset', 'gone', 'ping']) {
        source.addEventListener(name, ({ data }: MessageEvent<string>) => onEvent(name, data ? JSON.parse(data) : null))
      }
      source.onerror = onError
      return () => source.close()
    },
    after,
    now: Date.now,
    random: Math.random,
    isVisible: () => document.visibilityState === 'visible',
    isOnline,
    seemsOffline: () => !navigator.onLine,
    loadAnew,
    onLost: () => raiseDoubt(),
    onLeft: () => void deleteSaved(findStorage(), (one) => one === viewer),
    onApplied(applied) {
      void readAgain(queryClient, viewer, applied, (id) => copy.get('issue', id)?.key)
      // What the page offers goes by the role in the session.
      if (hasNewRole(applied, queryClient.getQueryData(sessionQuery.queryKey))) {
        void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey, refetchType: 'all' })
      }
    },
    onStatus,
  })

  const send: Send = async <T>(method: string, path: string, body?: unknown) => {
    let version: number | null = null
    const onHeaders = (answered: Headers) => {
      const sent = Number(answered.get('X-Sync-Version') ?? NaN)
      if (Number.isSafeInteger(sent)) version = sent
    }
    try {
      const data = await request<T>(method, path, body, headers, { signal: AbortSignal.timeout(PATIENCE), onHeaders })
      return { data, version }
    } catch (error) {
      if (!(error instanceof ApiError)) throw new ConnectionError('Sprout did not answer, so this may not have been saved.', { cause: error })
      if (error.code === 'viewer_changed') engine.lose()
      throw error
    }
  }
  const changes = createChanges(copy, { send, details, findIssue: views.idOf, me, isOnline, now: Date.now, newId: randomId, onMade: () => engine.expect() })
  return { viewer, copy, views, engine, changes }
}

export const sync = followSession({
  client: queryClient,
  lastSession,
  create,
  deleteSaved: (isMeant) => deleteSaved(findStorage(), isMeant),
})

onlineManager.subscribe(sync.look)
// It takes a page that was opened without a connection to have one, so it says nothing once there is.
window.addEventListener('online', sync.look)
document.addEventListener('visibilitychange', sync.look)
// It shows as if it were saved. The browser asks whether to leave all the same.
window.addEventListener('beforeunload', (event) => sync.running()?.copy.isSaving() && event.preventDefault())
// Back from the browser's history, where the page was kept as it was.
window.addEventListener('pageshow', ({ persisted }) => persisted && sync.look())

/** What to do when the API says that someone else may be signed in, or nobody. */
export const onDoubt = (raise: () => void) => {
  raiseDoubt = raise
}

/**
 * Takes whoever this browser last heard of to be signed in still, and asks. Only for pages that need someone to
 * be: others would lead away before the answer comes. Call it before `watchViewer`, which then takes care of
 * any other answer, and does not tell other tabs of something nobody has said yet.
 */
export function showLastSession() {
  const session = lastSession.recall()
  if (!session) return
  queryClient.setQueryData(sessionQuery.queryKey, session, { updatedAt: 0 })
  void queryClient.prefetchQuery(sessionQuery)
}
