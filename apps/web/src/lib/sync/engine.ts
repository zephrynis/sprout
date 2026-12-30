/**
 * Keeps the copy of one viewer up to date for as long as the page is open: from what was saved, then with what
 * changed since, then with what the API sends. See `docs/sync.md`. Everything outside is passed in.
 */
import { ApiError, ConnectionError, UnauthorizedError } from '@/lib/api/client'
import type { Applied, Copy } from './copy'
import { type Changes, type Everything, type Position, type Reset, SCHEMA } from './rows'
import type { Saved } from './saved'

const SECOND = 1000
/** The API sends something every 20 seconds, so after this long something holds the stream back. */
export const SILENCE = 45 * SECOND
/** How often to ask while it does. */
export const ASK_EVERY = 5 * SECOND
/** How long a change made here may take to arrive by itself. */
export const SOON = 1.5 * SECOND
const LONGEST_PAUSE = 30 * SECOND
/** A stream that ended sooner did not work, whatever it sent. */
const STEADY = 20 * SECOND

export interface SyncStatus {
  /** `ready` as soon as there is something to show, however old. */
  state: 'loading' | 'ready' | 'failed'
  /** Why it failed, or why changes do not arrive. Its message can be shown. */
  error: Error | null
  /** Whether changes arrive as they happen. */
  isLive: boolean
}

export interface StreamListener {
  onEvent: (name: string, data: unknown) => void
  /** It has ended, for whatever reason. */
  onError: () => void
}

export interface Outside {
  readChanges: (since: Position, signal: AbortSignal) => Promise<Changes | Reset>
  readEverything: (signal: AbortSignal) => Promise<Everything>
  /** Returns what closes it. */
  openStream: (since: Position, listener: StreamListener) => () => void
  /** Returns what calls it off. */
  after: (ms: number, run: () => void) => () => void
  now: () => number
  /** From 0 to 1. */
  random: () => number
  isVisible: () => boolean
  isOnline: () => boolean
  /** What the browser says, which is not always right. Only to say why something failed. */
  seemsOffline: () => boolean
  /** Loads a newer page. Returns false if that was tried a moment ago and did not help. */
  loadAnew: () => boolean
  /** Someone else may be signed in, or nobody. */
  onLost: () => void
  /** This person is no longer in the workspace. */
  onLeft: () => void
  onApplied: (applied: Applied) => void
  onStatus: () => void
}

export const isAboutViewer = (error: unknown) => error instanceof UnauthorizedError || (error instanceof ApiError && error.code === 'viewer_changed')

export type Engine = ReturnType<typeof createEngine>

export function createEngine(copy: Copy, saved: Saved, outside: Outside) {
  let status: SyncStatus = { state: 'loading', error: null, isLive: false }
  let isStopped = true
  /** Not going on before it is known who is signed in. */
  let isLost = false
  let aborter = new AbortController()
  let reading: Promise<boolean> | null = null
  let stream: { close: () => void; openedAt: number; hasDelivered: boolean } | null = null
  let lastHeard = 0
  /** How often it went wrong since it last worked. */
  let failures = 0
  let losses = 0
  let mustReadAll = false
  /** What the copy does not have can still be something it has not heard of. */
  let isBehind = true
  /** Resets since the last answer that was none. */
  let resets = 0
  /** The connection goes on from here at some point. */
  let cancelRetry: (() => void) | null = null
  /** Asks if nothing has been heard until then. */
  let cancelWatch: (() => void) | null = null
  let cancelExpect: (() => void) | null = null

  function setStatus(next: Partial<SyncStatus>) {
    const now = { ...status, ...next }
    if (now.state === status.state && now.error?.message === status.error?.message && now.isLive === status.isLive) return
    status = now
    outside.onStatus()
  }

  const canRun = () => !isStopped && !isLost
  const canListen = () => canRun() && copy.position() !== null && outside.isVisible() && outside.isOnline()

  function closeStream() {
    stream?.close()
    stream = null
  }
  function disconnect() {
    closeStream()
    cancelRetry?.()
    cancelWatch?.()
    cancelRetry = cancelWatch = null
  }

  /** Random, so that not everyone comes back in the same moment after the API was away. */
  const pause = () => Math.min(LONGEST_PAUSE, SECOND * 2 ** failures++) * (0.5 + outside.random() / 2)
  function retry(run: () => void) {
    cancelRetry?.()
    cancelRetry = outside.after(pause(), () => {
      cancelRetry = null
      run()
    })
  }

  /** Asking every few seconds is only for an API that answers. */
  function startLater() {
    cancelWatch?.()
    cancelWatch = null
    retry(connect)
  }

  function lose() {
    if (!canRun()) return
    isLost = true
    disconnect()
    setStatus({ isLive: false })
    outside.onLost()
  }

  function fail(error: unknown) {
    const message = outside.seemsOffline() ? 'You are offline.' : 'Sprout cannot be reached at the moment.'
    setStatus({ error: new ConnectionError(message, { cause: error }), isLive: false, ...(copy.position() ? {} : { state: 'failed' }) })
    return false
  }

  /** The page and the API do not understand each other's rows. */
  function mismatch(schema: number) {
    closeStream()
    if (schema > SCHEMA && outside.loadAnew()) {
      stop()
      return false
    }
    const message = schema > SCHEMA ? 'Sprout has been updated. Load this page again to go on.' : 'Sprout is being updated. This page goes on once that is done.'
    setStatus({ error: new Error(message), isLive: false, ...(copy.position() ? {} : { state: 'failed' }) })
    return false
  }

  function keep(applied: Applied) {
    saved.write(applied, copy)
    outside.onApplied(applied)
  }

  /** Brings the copy up to date. Answers whether that worked. Those who ask at the same time share an answer. */
  const read = () => (reading ??= readNow(aborter.signal).finally(() => (reading = null)))

  async function readNow(signal: AbortSignal): Promise<boolean> {
    const since = copy.position()
    const asked = copy.tick()
    try {
      if (since && !mustReadAll) {
        const answer = await outside.readChanges(since, signal)
        if (signal.aborted) return false
        const applied = 'reset' in answer ? null : copy.apply(answer, asked)
        if (applied && applied !== 'gap') {
          if (applied === 'old') saved.confirm(since)
          else keep(applied)
          resets = 0
          return succeed()
        }
        if ('reset' in answer && answer.schema !== SCHEMA) return mismatch(answer.schema)
        startOver()
        // Once at once. If it goes on like this, only after a pause.
        if (resets > 1) return fail(new Error('reset'))
        return await readNow(signal)
      }
      const everything = await outside.readEverything(signal)
      if (signal.aborted) return false
      if (everything.schema !== SCHEMA) return mismatch(everything.schema)
      // One that is open goes on from before this.
      closeStream()
      mustReadAll = false
      keep(copy.replace(everything, asked))
      succeed()
      if (canListen()) listen()
      return true
    } catch (error) {
      if (signal.aborted) return false
      if (isAboutViewer(error)) {
        lose()
        return false
      }
      return fail(error)
    }
  }

  function startOver() {
    // The stream and an answer that was under way can both say so.
    if (!mustReadAll) resets++
    mustReadAll = true
    isBehind = true
    closeStream()
  }

  function succeed() {
    losses = 0
    const wasBehind = isBehind
    isBehind = mustReadAll
    setStatus({ state: 'ready', error: null, isLive: true })
    if (wasBehind && !isBehind) outside.onStatus()
    return true
  }

  /** Reads what is new, then has it sent. */
  async function connect() {
    disconnect()
    if (!canRun()) return
    if (!outside.isOnline()) return void fail(new Error('offline'))
    if (copy.position() && !outside.isVisible()) return
    const { signal } = aborter
    // One that was under way may have been asked for before it was known that everything has to be read.
    const isRead = (await read()) && (!mustReadAll || (await read()))
    if (signal.aborted || !canRun() || stream || cancelRetry) return
    if (isRead) listen()
    else startLater()
  }

  function listen() {
    closeStream()
    cancelRetry?.()
    cancelRetry = null
    const position = copy.position()
    if (!position || !canListen()) return
    const mine = { close: () => {}, openedAt: outside.now(), hasDelivered: false }
    stream = mine
    mine.close = outside.openStream(position, {
      onEvent: (name, data) => {
        if (stream !== mine) return
        mine.hasDelivered = true
        receive(name, data)
      },
      onError: () => {
        if (stream === mine) void reconnect(mine)
      },
    })
    if (!cancelWatch) watch()
  }

  function receive(name: string, data: unknown) {
    if (name === 'gone') {
      if ((data as { reason?: string } | null)?.reason === 'left') outside.onLeft()
      return lose()
    }
    lastHeard = outside.now()
    watch()
    if (name === 'reset') {
      const { schema } = data as Reset
      if (schema !== SCHEMA) mismatch(schema)
      else startOver()
      if (!canRun()) return
      if (schema === SCHEMA && resets === 1) void connect()
      else startLater()
      return
    }
    setStatus({ error: null, isLive: true })
    if (name === 'ping') {
      resets = 0
      if ((data as { version: number }).version > (copy.position()?.version ?? 0)) void read()
    } else if (name === 'change') {
      const applied = copy.apply(data as Changes)
      if (applied === 'gap') return void read()
      resets = 0
      if (applied !== 'old') keep(applied)
    }
  }

  /** A stream does not say why it ended, so that is asked for. */
  async function reconnect({ openedAt, hasDelivered }: { openedAt: number; hasDelivered: boolean }) {
    closeStream()
    if (hasDelivered && outside.now() - openedAt >= STEADY) failures = 0
    const { signal } = aborter
    const isRead = await read()
    if (signal.aborted || !canListen() || stream || cancelRetry) return
    if (isRead) retry(listen)
    else startLater()
  }

  /** Asks if no stream has delivered anything for too long, and then again and again until one does. */
  function watch() {
    cancelWatch?.()
    cancelWatch = outside.after(Math.max(ASK_EVERY, lastHeard + SILENCE - outside.now()), async () => {
      cancelWatch = null
      if (!canListen()) return
      // It may only look open, such as after the computer has slept.
      if (stream && outside.now() - stream.openedAt >= SILENCE) {
        closeStream()
        if (!cancelRetry) retry(listen)
      }
      const { signal } = aborter
      const isRead = await read()
      if (signal.aborted || !canListen() || cancelWatch) return
      if (isRead) watch()
      else startLater()
    })
  }

  /** The tab can be seen again or is back online, or someone does not want to wait. */
  function wake() {
    setStatus({ state: status.state === 'failed' ? 'loading' : status.state, error: null })
    failures = 0
    isBehind = true
    lastHeard = outside.now()
    void connect()
  }

  /** A change made here is on its way back. Asks for it if it does not come by itself. */
  function expect(ms = SOON) {
    cancelExpect ??= outside.after(ms, async () => {
      cancelExpect = null
      // One that is under way may have been asked for too early.
      await reading
      if (!canRun() || !outside.isOnline() || !copy.isWaiting()) return
      await read()
      if (copy.isWaiting()) expect(ASK_EVERY)
    })
  }

  function stop() {
    isStopped = true
    aborter.abort()
    reading = null
    disconnect()
    cancelExpect?.()
    cancelExpect = null
    saved.close()
  }

  return {
    status: () => status,
    /** Whether the copy was not brought up to date since the page was opened or last looked at. */
    isBehind: () => isBehind,

    async start() {
      isStopped = false
      lastHeard = outside.now()
      const kept = await saved.load()
      if (isStopped || copy.position()) return
      if (kept) {
        copy.replace(kept)
        setStatus({ state: 'ready' })
      }
      void connect()
    },
    stop,

    /** The tab can be seen, or no longer, or the connection came or went. */
    look() {
      if (!canRun()) return
      if (outside.isVisible() && outside.isOnline()) return wake()
      disconnect()
      if (!outside.isOnline()) fail(new Error('offline'))
    },
    retry: wake,

    /** Whoever this is for turned out to be signed in still. */
    resume() {
      if (isStopped || !isLost) return
      isLost = false
      lastHeard = outside.now()
      if (losses++ === 0) void connect()
      else retry(connect)
    },
    lose,

    expect,
  }
}
