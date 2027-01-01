/** What is known about agents, for whoever the page shows. It is read again as it changes. */
import { useQuery } from '@tanstack/react-query'
import { agentRunQuery, issueAgentsQuery, pullAgentsQuery, pullReviewsQuery } from '@/lib/api/agents'
import { useIsGuest, useViewer } from '@/lib/session'
import { useSyncStatus } from '@/lib/sync'

export const useIssueAgents = (issueKey: string) => useQuery({ ...issueAgentsQuery(issueKey, useViewer(), useSyncStatus().isLive), enabled: !useIsGuest() })
export const usePullAgents = (pullRequestId: string) => useQuery(pullAgentsQuery(pullRequestId, useViewer(), useSyncStatus().isLive))
export const usePullReviews = (pullRequestId: string) => useQuery(pullReviewsQuery(pullRequestId, useViewer(), useSyncStatus().isLive))
export const useAgentRun = (id: string) => useQuery(agentRunQuery(id, useViewer(), useSyncStatus().isLive))
