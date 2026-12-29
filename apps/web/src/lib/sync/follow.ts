/**
 * Runs an engine for whoever is signed in, and decides whose copies stay in this browser. `viewer-change.ts`
 * takes care of the page itself when that changes.
 */
import type { QueryClient } from '@tanstack/react-query'
import type { Session } from '@/lib/api/client'
import { sessionQuery, workspacesQuery } from '@/lib/api/queries'
import { viewerIn, viewerOf } from '@/lib/session'
import type { SyncChanges } from './changes'
import type { Copy } from './copy'
import type { Engine } from './engine'
import type { LastSession } from './last-session'
import type { Views } from './views'

/** All there is for one viewer. */
export interface Running {
  viewer: string
  copy: Copy
  views: Views
  engine: Engine
  changes: SyncChanges
}

interface Outside {
  client: QueryClient
  lastSession: LastSession
  /** Makes everything for a viewer, without starting it. `onChange` is to be told whenever there is something new to show. */
  create: (viewer: string, onChange: () => void) => Running
  /** Deletes the saved copies of those that are meant. */
  deleteSaved: (isMeant: (viewer: string) => boolean) => Promise<void>
}

const userOf = (viewer: string) => viewer.split('.')[0]
const workspaceOf = (viewer: string) => viewer.split('.')[1]

export type Sync = ReturnType<typeof followSession>

export function followSession({ client, lastSession, create, deleteSaved }: Outside) {
  let running: Running | null = null
  /** Only pages for people who are signed in need the copy. */
  let isWanted = false
  const listeners = new Set<() => void>()
  const tell = () => {
    for (const listener of listeners) listener()
  }

  function run(viewer: string) {
    if (running?.viewer === viewer) return running.engine.resume()
    if (running === null && viewer === '') return
    running?.engine.stop()
    running = viewer === '' ? null : create(viewer, tell)
    tell()
    void running?.engine.start()
  }

  function onSession(session: Session | null, isOwn: boolean) {
    if (session) {
      lastSession.remember(session)
      void deleteSaved((viewer) => userOf(viewer) !== session.user.id)
    } else {
      // Also if the session has only expired: showing the copy before the answer comes would show it to anyone.
      lastSession.forget()
      if (isOwn) void deleteSaved(() => true)
    }
    if (isWanted || !session) run(viewerOf(session))
  }

  const stopFollowing = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    const { queryKey, state } = event.query
    if (queryKey[0] === sessionQuery.queryKey[0]) onSession(state.data as Session | null, event.action.manual === true)
    const user = userOf(viewerIn(client))
    if (queryKey[0] === workspacesQuery.queryKey[0] && user !== '') {
      const joined = (state.data as { id: string }[]).map(({ id }) => id)
      void deleteSaved((viewer) => userOf(viewer) === user && !joined.includes(workspaceOf(viewer)))
    }
  })

  return {
    running: () => running,

    /** From now on there is an engine for as long as someone is signed in. */
    start() {
      isWanted = true
      const viewer = viewerIn(client)
      if (running?.viewer !== viewer) run(viewer)
    },
    /** For the tab or the connection coming and going. */
    look: () => running?.engine.look(),

    /**
     * Someone is about to sign out here. The API ends the stream right after that, which would look as if the
     * session had expired, and the page may be gone before it is known to be otherwise.
     */
    async leave() {
      running?.engine.stop()
      lastSession.forget()
      await deleteSaved(() => true)
    },

    /** Tells whenever there may be something new to show. */
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    stop() {
      stopFollowing()
      running?.engine.stop()
      running = null
    },
  }
}
