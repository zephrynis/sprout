/**
 * Which repositories a workspace shows pull requests from. Nothing starts by itself: connections
 * were made to list repositories, and showing one lets every member read its code.
 */
import { and, asc, eq, notInArray } from 'drizzle-orm'
import { z } from 'zod'
import type { Auth } from '../auth.ts'
import { type LoadedConnection, useConnection } from '../connections/credentials.ts'
import type { Method, Repository } from '../connections/registry.ts'
import { asApiError } from '../connections/service.ts'
import { db } from '../db/client.ts'
import { connections, integrations, repositories } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'

export type RepositoryRow = typeof repositories.$inferSelect

/** The host ids of the repositories shown through a connection. */
export async function shownThrough(connectionId: string) {
  const rows = await db.select({ hostId: repositories.hostId }).from(repositories).where(eq(repositories.connectionId, connectionId))
  return rows.map(({ hostId }) => hostId)
}

/**
 * Shows exactly these repositories through a connection. Removing one removes everything Sprout
 * kept about its pull requests.
 */
export async function chooseRepositories(auth: Auth, { connection, provider }: LoadedConnection, hostIds: string[]) {
  const { code } = provider
  if (!code || connection.ownerType !== 'workspace') {
    throw new ApiError(400, 'invalid_request', 'Only a workspace\'s connection can show pull requests.')
  }
  const shown = new Set(await shownThrough(connection.id))
  let reachable: Repository[] = []
  // Asked here rather than trusting what the browser says a repository is called. Hiding needs no answer from the host.
  if (hostIds.some((id) => !shown.has(id))) {
    const list = await useConnection(connection.id, (client) => code.listRepositories(client, connection.method as Method)).catch(asApiError)
    reachable = list.repositories
  }
  const added = hostIds.filter((id) => !shown.has(id)).map((id) => reachable.find((repository) => repository.id === id))
  if (added.includes(undefined)) throw notFound('Repository')

  await db.transaction(async (tx) => {
    // Held until the end, so it cannot be disconnected halfway, and two owners choosing at once take turns.
    const [still] = await tx.select({ id: connections.id }).from(connections).where(eq(connections.id, connection.id)).for('update')
    if (!still) throw notFound('Connection')
    await tx
      .delete(repositories)
      .where(and(eq(repositories.connectionId, connection.id), hostIds.length > 0 ? notInArray(repositories.hostId, hostIds) : undefined))
    for (const repository of added as Repository[]) {
      const [row] = await tx
        .insert(repositories)
        .values({
          workspaceId: auth.workspace.id,
          integrationId: connection.integrationId,
          connectionId: connection.id,
          hostId: repository.id,
          name: repository.name,
          url: repository.url,
          private: repository.private,
          defaultBranch: repository.defaultBranch,
        })
        .onConflictDoNothing()
        .returning({ id: repositories.id })
      if (row) continue
      const [other] = await tx
        .select({ connectionId: repositories.connectionId, name: connections.name })
        .from(repositories)
        .innerJoin(connections, eq(connections.id, repositories.connectionId))
        .where(
          and(
            eq(repositories.workspaceId, auth.workspace.id),
            eq(repositories.integrationId, connection.integrationId),
            eq(repositories.hostId, repository.id),
          ),
        )
      // Someone else added it through this connection a moment ago.
      if (other?.connectionId === connection.id) continue
      throw new ApiError(400, 'already_shown', `${repository.name} is already shown through the connection ${other?.name ?? 'of another account'}.`)
    }
  })
}

/** An installed app's connection now covers fewer repositories. The others can no longer be read, so stop showing them. */
export const hideUncovered = (database: Pick<typeof db, 'delete'>, connectionId: string, coveredHostIds: string[]) =>
  database.delete(repositories).where(and(eq(repositories.connectionId, connectionId), notInArray(repositories.hostId, coveredHostIds)))

/** The repositories a workspace shows, as any member sees them. */
export async function listShown(auth: Auth) {
  const rows = await db
    .select({ repository: repositories, integration: integrations })
    .from(repositories)
    .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
    .where(eq(repositories.workspaceId, auth.workspace.id))
    .orderBy(asc(repositories.name), asc(repositories.id))
  return rows.map((row) => showRepository(row, auth))
}

export const showRepository = (
  { repository, integration }: { repository: RepositoryRow; integration: typeof integrations.$inferSelect },
  auth: Auth,
) => ({
  id: repository.id,
  name: repository.name,
  url: repository.url,
  private: repository.private,
  defaultBranch: repository.defaultBranch,
  connectionId: repository.connectionId,
  integration: { id: integration.id, name: integration.name, provider: integration.provider },
  syncedAt: repository.syncedAt,
  lastEventAt: repository.lastEventAt,
  /** What is wrong is for those who can do something about it. */
  error: auth.role === 'owner' ? repository.error : repository.error && 'Sprout could not read this repository.',
})

/** A repository of the person's present workspace. Any other does not seem to exist. */
export async function findRepository(auth: Auth, id: string) {
  const [row] = z.uuid().safeParse(id).success
    ? await db
        .select({ repository: repositories, integration: integrations })
        .from(repositories)
        .innerJoin(integrations, eq(integrations.id, repositories.integrationId))
        .where(and(eq(repositories.id, id), eq(repositories.workspaceId, auth.workspace.id)))
    : []
  if (!row) throw notFound('Repository')
  return row
}
