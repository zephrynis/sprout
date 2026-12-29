import { useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { Session } from '@/lib/api/client'
import { sessionQuery } from '@/lib/api/queries'
import { queryClient } from '@/lib/query-client'

export type { Session } from '@/lib/api/client'

/** Who is signed in, or null. Pages under the app layout can rely on it being set. */
export function useSession() {
  return useQuery(sessionQuery).data ?? null
}

/** Whether they only see the teams they were added to. The API refuses guests what is hidden from them with this. */
export const useIsGuest = () => useSession()?.role === 'guest'

/**
 * Whom this page shows as signed in, and in which workspace. Sent along with what is confirmed here, because
 * by then the browser can be signed in as someone else. Take it when the question is asked, not when it is answered.
 */
export function useViewer() {
  return viewerOf(useSession())
}

export const viewerOf = (session: Session | null | undefined) => (session ? `${session.user.id}.${session.workspace.id}` : '')

/** The same, outside of components. Empty while nobody is signed in or that is not known yet. */
export const viewerIn = (client: QueryClient) => viewerOf(client.getQueryData(sessionQuery.queryKey))

/** Name to attribute changes to when the UI shows them before the server confirms. */
export function currentUserName() {
  return queryClient.getQueryData(sessionQuery.queryKey)?.user.name ?? 'You'
}
