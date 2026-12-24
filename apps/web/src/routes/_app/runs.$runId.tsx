import { createFileRoute } from '@tanstack/react-router'
import { RunPage } from '@/components/agents/run-page'
import { useOpenNavigation } from '@/components/shell/app-shell'
import { agentRunQuery } from '@/lib/api/agents'
import { viewerIn } from '@/lib/session'

export const Route = createFileRoute('/_app/runs/$runId')({
  loader: ({ context, params, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(agentRunQuery(params.runId, viewerIn(context.queryClient)))
  },
  component: Page,
})

function Page() {
  return <RunPage runId={Route.useParams().runId} onOpenNavigation={useOpenNavigation()} />
}
