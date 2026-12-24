/**
 * What was read about agents can quote private code, and a browser has one session for all its tabs. So once
 * someone else signs in, or another workspace is opened, this deletes it here, also if that was in another tab.
 */
import type { Query, QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import { agentAccountsQuery, sessionQuery } from '@/lib/api/queries'
import { viewerIn } from '@/lib/session'

/** Tells the other tabs who is signed in. A `BroadcastChannel`, or null where there is none. */
type Tabs = Pick<BroadcastChannel, 'postMessage'> & { onmessage: ((event: MessageEvent) => void) | null }

const AGENTS = { queryKey: ['agents'] }

const isAboutViewer = (error: unknown) => error instanceof ApiError && error.code === 'viewer_changed'
const userOf = (viewer: string) => viewer.split('.')[0]

/** Returns what ends it. `onSignedOut` is for a page about agents on which nobody is signed in any more. */
export function watchViewer(client: QueryClient, tabs: Tabs | null, onSignedOut: () => void) {
  const cache = client.getQueryCache()
  let viewer = viewerIn(client)
  /** Set from when someone else may be signed in until that is known. */
  let isUnsure = false
  let wasShown = false

  /**
   * Also drops the answers that are still on their way, and shows that on the page at once. The page may
   * already be reading as whoever is signed in now, and that stays.
   */
  const forget = (except?: string) => {
    for (const query of cache.findAll(AGENTS)) if (except === undefined || query.queryKey[1] !== except) query.reset()
  }
  const askWhoItIs = () => {
    wasShown ||= cache.findAll({ ...AGENTS, type: 'active' }).length > 0
    isUnsure = true
    forget()
    void client.invalidateQueries({ queryKey: sessionQuery.queryKey, refetchType: 'all' })
  }

  const onSession = () => {
    const now = viewerIn(client)
    const before = viewer
    const wasUnsure = isUnsure
    isUnsure = false
    if (now !== before) {
      viewer = now
      forget(now)
      if (userOf(now) !== userOf(before)) void client.resetQueries({ queryKey: agentAccountsQuery.queryKey })
      tabs?.postMessage(now)
      if (now === '' && wasUnsure && wasShown) onSignedOut()
    } else if (wasUnsure) {
      // It was someone else only for a moment. Pages that show them go on.
      void client.refetchQueries({ queryKey: [...AGENTS.queryKey, viewer], type: 'active' })
    }
    wasShown = false
  }

  const stop = cache.subscribe((event) => {
    if (event.type !== 'updated') return
    const { query, action } = event as { query: Query; action: { type: string; error?: unknown } }
    if (action.type === 'success' && query.queryKey[0] === sessionQuery.queryKey[0]) onSession()
    // Not while the query is still being told about it.
    if (action.type === 'error' && isAboutViewer(action.error)) queueMicrotask(askWhoItIs)
  })
  if (tabs) {
    tabs.onmessage = ({ data }) => {
      if (data !== viewer) askWhoItIs()
    }
  }
  return () => {
    stop()
    if (tabs) tabs.onmessage = null
  }
}
