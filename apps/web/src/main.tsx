import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ViewerGate } from '@/components/shell/viewer-gate'
import { queryClient } from '@/lib/query-client'
import { onDoubt, showLastSession } from '@/lib/sync/browser'
import { startTheme } from '@/lib/theme'
import { createDoubt, watchViewer } from '@/lib/viewer-change'
import { routeTree } from './routeTree.gen'
import './index.css'

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  // Loaders only prime the query cache, so let TanStack Query decide what is stale.
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  // One issue's page is replaced by the next, which should not start where that was scrolled to.
  scrollToTopSelectors: ['[data-scroll="detail"]'],
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

startTheme()

const opened = router.matchRoutes(router.latestLocation)
if (opened.some(({ routeId }) => routeId === '/_app')) showLastSession()

const doubt = createDoubt()
watchViewer(queryClient, 'BroadcastChannel' in window ? new BroadcastChannel('sprout.viewer') : null, doubt, () => window.location.reload())
onDoubt(doubt.raise)

// The code of the page being opened, without waiting to hear who is signed in. If this fails, the
// router tries again when it gets there.
for (const { routeId } of opened) {
  router.loadRouteChunk(router.routesById[routeId as keyof typeof router.routesById])?.catch(() => {})
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ViewerGate doubt={doubt}>
        <RouterProvider router={router} />
      </ViewerGate>
    </QueryClientProvider>
  </StrictMode>,
)
