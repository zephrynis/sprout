import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { ApiError, UnauthorizedError, messageOf } from '@/lib/api/client'
import { showFailure } from '@/lib/toasts'

declare module '@tanstack/react-query' {
  interface Register {
    /** `failure` is shown over the page when the change fails, for changes that have no place of their own to say so. */
    mutationMeta: { failure?: string }
  }
}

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
  mutationCache: new MutationCache({
    onError: (error, _variables, _onMutateResult, mutation) => {
      if (error instanceof UnauthorizedError) return goToSignIn()
      // The issue page asks about this one itself.
      if (error instanceof ApiError && error.code === 'confirm_public') return
      if (mutation.meta?.failure) showFailure(messageOf(error, mutation.meta.failure))
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Retry network hiccups once, but never an answer the server gave on purpose (4xx).
      retry: (failureCount, error) =>
        failureCount < 1 && !(error instanceof Error && 'status' in error),
    },
    // Without a connection it fails at once. It would otherwise wait, and merge or delete something much later.
    mutations: { networkMode: 'always' },
  },
})
