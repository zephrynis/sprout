import { createFileRoute } from '@tanstack/react-router'
import { RunPage } from '@/components/agents/run-page'
import { NotForGuests } from '@/components/shell/not-for-guests'
import { agentRunQuery } from '@/lib/api/agents'
import { viewerIn } from '@/lib/session'

export const Route = createFileRoute('/_app/runs/$runId')({
  loader: ({ context, params, preload }) => {
    if (!preload) void context.queryClient.prefetchQuery(agentRunQuery(params.runId, viewerIn(context.queryClient)))
  },
  component: Page,
})

function Page() {
  const { runId } = Route.useParams()
  return <NotForGuests><RunPage runId={runId} /></NotForGuests>
}
