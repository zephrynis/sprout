/**
 * A browser has one session for all its tabs. Once someone else signs in, another workspace is opened or
 * someone signs out in another tab, nothing on this page may stay: it would be shown, and changed, under the
 * wrong name. So everything that was read is deleted, and the page is loaded anew.
 *
 * What was read about agents can quote private code, so that goes as soon as there is any doubt.
 */
import type { Query, QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import { sessionQuery } from '@/lib/api/queries'
import { viewerIn } from '@/lib/session'

/** Tells the other tabs who is signed in. A `BroadcastChannel`, or null where there is none. */
type Tabs = Pick<BroadcastChannel, 'postMessage'> & { onmessage: ((event: MessageEvent) => void) | null }

const AGENTS = { queryKey: ['agents'] }

const isAboutViewer = (error: unknown) => error instanceof ApiError && error.code === 'viewer_changed'
const userOf = (viewer: string) => viewer.split('.')[0]

/**
 * Returns what ends it. `reload` loads the page anew, which also closes dialogs and drops what was typed for
 * the one before. If nobody is signed in any more, the app's routes then lead to sign-in.
 */
export function watchViewer(client: QueryClient, tabs: Tabs | null, reload: () => void) {
  const cache = client.getQueryCache()
  let viewer = viewerIn(client)
  /** Set from when someone else may be signed in until that is known. */
  let isUnsure = false

  /**
   * Also drops the answers that are still on their way, and shows that on the page at once. The page may
   * already be reading as whoever is signed in now, and that stays.
   */
  const forget = (except?: string) => {
    for (const query of cache.findAll(AGENTS)) if (except === undefined || query.queryKey[1] !== except) query.reset()
  }
  const askWhoItIs = () => {
    isUnsure = true
    forget()
    void client.invalidateQueries({ queryKey: sessionQuery.queryKey, refetchType: 'all' })
  }

  /** `isOwn`: this tab was told by what it did itself, such as switching workspace, and not by asking. */
  const onSession = (isOwn: boolean) => {
    const now = viewerIn(client)
    const before = viewer
    const wasUnsure = isUnsure
    isUnsure = false
    if (now !== before) {
      viewer = now
      forget(now)
      tabs?.postMessage(now)
      // Whoever changes it here also takes care of the page. But this tab may have been out of date by then, and
      // the answer is about someone else. Before anyone was known, there was nothing to show.
      const isExpected = isOwn && (now === '' || userOf(now) === userOf(before))
      if (before !== '' && !isExpected) {
        for (const query of cache.getAll()) {
          if (query.queryKey[0] !== sessionQuery.queryKey[0] && query.queryKey[0] !== AGENTS.queryKey[0]) query.reset()
        }
        reload()
      }
    } else if (wasUnsure) {
      // It was someone else only for a moment. Pages that show them go on.
      void client.refetchQueries({ queryKey: [...AGENTS.queryKey, viewer], type: 'active' })
    }
  }

  const stop = cache.subscribe((event) => {
    if (event.type !== 'updated') return
    const { query, action } = event as { query: Query; action: { type: string; error?: unknown; manual?: boolean } }
    if (action.type === 'success' && query.queryKey[0] === sessionQuery.queryKey[0]) onSession(action.manual === true)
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
