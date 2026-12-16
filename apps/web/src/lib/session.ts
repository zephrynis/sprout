import { useQuery } from '@tanstack/react-query'
import { sessionQuery } from '@/lib/api/queries'
import { queryClient } from '@/lib/query-client'

export type { Session } from '@/lib/api/client'

/** Who is signed in, or null. Pages under the app layout can rely on it being set. */
export function useSession() {
  return useQuery(sessionQuery).data ?? null
}

/** Name to attribute changes to when the UI shows them before the server confirms. */
export function currentUserName() {
  return queryClient.getQueryData(sessionQuery.queryKey)?.user.name ?? 'You'
}
