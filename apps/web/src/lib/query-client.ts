import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { UnauthorizedError } from '@/lib/api/client'

/**
 * A request found the session gone (expired, or signed out in another tab):
 * go to sign-in and come back to this page afterwards.
 */
function handleSessionLost(error: unknown) {
  if (error instanceof UnauthorizedError) goToSignIn()
}

export function goToSignIn() {
  const { pathname, search } = window.location
  if (pathname === '/sign-in' || pathname === '/sign-up' || pathname.startsWith('/public/')) return
  window.location.assign(`/sign-in?redirect=${encodeURIComponent(pathname + search)}`)
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: handleSessionLost }),
  mutationCache: new MutationCache({ onError: handleSessionLost }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Retry network hiccups once, but never an answer the server gave on purpose (4xx).
      retry: (failureCount, error) =>
        failureCount < 1 && !(error instanceof Error && 'status' in error),
    },
  },
})
