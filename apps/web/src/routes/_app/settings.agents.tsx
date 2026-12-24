import { createFileRoute } from '@tanstack/react-router'
import { WorkspaceAgentsPage } from '@/components/agents/workspace-agents-page'

export const Route = createFileRoute('/_app/settings/agents')({
  component: WorkspaceAgentsPage,
})
