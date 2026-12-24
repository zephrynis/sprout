/** The repositories a workspace shows, and whether its agents may use them as far as Sprout itself knows. */
import { and, asc, eq } from 'drizzle-orm'
import { findProvider } from '../connections/registry.ts'
import { db } from '../db/client.ts'
import { agentExcludedRepositories, connections, integrations, repositories } from '../db/schema.ts'
import { isProven } from './provider-trial.ts'

export async function shownToAgents(workspaceId: string) {
  const rows = await db
    .select({ repository: repositories, integration: integrations, method: connections.method, exclusionId: agentExcludedRepositories.id })
    .from(repositories)
    .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
    .innerJoin(connections, eq(connections.id, repositories.connectionId))
    .leftJoin(
      agentExcludedRepositories,
      and(
        eq(agentExcludedRepositories.workspaceId, repositories.workspaceId),
        eq(agentExcludedRepositories.integrationId, repositories.integrationId),
        eq(agentExcludedRepositories.hostId, repositories.hostId),
      ),
    )
    .where(eq(repositories.workspaceId, workspaceId))
    .orderBy(asc(repositories.name), asc(repositories.id))
  return rows.map(({ repository, integration, method, exclusionId }) => {
    const isSupported = findProvider(integration.provider).code?.agents !== undefined
    /** Why agents cannot work there although nobody keeps them out. */
    const problem = !isSupported
      ? `Agents cannot work with ${integration.name} yet.`
      : !integration.enabled
        ? 'An administrator has turned off the service it is on.'
        : method !== 'app'
          ? 'Agents need it to be connected through an installed GitHub App.'
          : null
    const canPublish = !repository.private && isProven(integration.baseUrl)
    return { repository, integration, exclusionId, problem, isUsable: problem === null && exclusionId === null, canPublish }
  })
}
