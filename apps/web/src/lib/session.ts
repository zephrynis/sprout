import { useQuery } from '@tanstack/react-query'
import { sessionQuery } from '@/lib/api/queries'
import { queryClient } from '@/lib/query-client'

export type { Session } from '@/lib/api/client'

/** Who is signed in, or null. Pages under the app layout can rely on it being set. */
export function useSession() {
  return useQuery(sessionQuery).data ?? null
}

/**
 * Whom this page shows as signed in, and in which workspace. Sent along with what is confirmed here, because
 * by then the browser can be signed in as someone else. Take it when the question is asked, not when it is answered.
 */
export function useViewer() {
  const session = useSession()
  return session ? `${session.user.id}.${session.workspace.id}` : ''
}

/** Name to attribute changes to when the UI shows them before the server confirms. */
export function currentUserName() {
  return queryClient.getQueryData(sessionQuery.queryKey)?.user.name ?? 'You'
}
