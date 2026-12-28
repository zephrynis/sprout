/** A workspace's settings for agents. Its owners only, and only from a browser session. */
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { requireShownViewer } from '../agents/identity.ts'
import { protectionOfAll } from '../agents/protection.ts'
import { runnerInstalled } from '../agents/runner.ts'
import { shownToAgents } from '../agents/usable.ts'
import { type AppEnv, requireOwner, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { agentExcludedRepositories, agentSettings, integrations, repositories, users } from '../db/schema.ts'
import { jsonBody, notFound } from '../http.ts'
import { findRepository } from '../pulls/repositories.ts'
import { LIMITS, countAttempt } from '../rate-limit.ts'

const switches = {
  enabled: agentSettings.enabled,
  allowPrivateToPublic: agentSettings.allowPrivateToPublic,
  allowWorkflowChanges: agentSettings.allowWorkflowChanges,
  reviewDrafts: agentSettings.reviewDrafts,
}
const settingsBody = z
  .object({ enabled: z.boolean(), allowPrivateToPublic: z.boolean(), allowWorkflowChanges: z.boolean(), reviewDrafts: z.boolean() })
  .partial()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), 'Nothing to change.')
const excludeBody = z.object({ repositoryId: z.uuid() })

async function settingsOf(workspaceId: string) {
  const [settings] = await db
    .select(switches)
    .from(agentSettings)
    .where(eq(agentSettings.workspaceId, workspaceId))
  const excludedRepositories = await db
    .select({
      id: agentExcludedRepositories.id,
      /** Null while the workspace does not show it. It stays excluded if it is shown again. */
      repositoryId: repositories.id,
      name: agentExcludedRepositories.name,
      integration: { id: integrations.id, name: integrations.name, provider: integrations.provider },
      excludedBy: users.name,
      createdAt: agentExcludedRepositories.createdAt,
    })
    .from(agentExcludedRepositories)
    .innerJoin(integrations, eq(integrations.id, agentExcludedRepositories.integrationId))
    .leftJoin(
      repositories,
      and(
        eq(repositories.workspaceId, agentExcludedRepositories.workspaceId),
        eq(repositories.integrationId, agentExcludedRepositories.integrationId),
        eq(repositories.hostId, agentExcludedRepositories.hostId),
      ),
    )
    .leftJoin(users, eq(users.id, agentExcludedRepositories.excludedById))
    .where(eq(agentExcludedRepositories.workspaceId, workspaceId))
    .orderBy(asc(agentExcludedRepositories.name), asc(agentExcludedRepositories.id))
  const shown = await shownToAgents(workspaceId)
  return {
    /** Whose settings these are, so that a page never shows one workspace's switches as another's. */
    workspaceId,
    isInstalled: runnerInstalled(),
    ...(settings ?? { enabled: false, allowPrivateToPublic: false, allowWorkflowChanges: false, reviewDrafts: false }),
    excludedRepositories,
    /** Those the workspace shows, excluded ones too. */
    repositories: shown.map(({ repository, integration, problem }) => ({
      id: repository.id,
      name: repository.name,
      private: repository.private,
      defaultBranch: repository.defaultBranch,
      integration: { id: integration.id, name: integration.name, provider: integration.provider },
      problem,
    })),
  }
}

/** Mounted at `/agents`. */
export const agentRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    requireSession(c.var.auth)
    await next()
  })
  .use(requireShownViewer)
  .use(requireOwner)

  .get('/settings', async (c) => c.json(await settingsOf(c.var.auth.workspace.id)))

  /** By repository, for those that agents may use. Apart from the settings, because it asks the code host. */
  .get('/protection', async (c) => {
    countAttempt(c, LIMITS.agentProtectionPerUser, c.var.auth.user.id)
    const usable = (await shownToAgents(c.var.auth.workspace.id)).filter(({ isUsable }) => isUsable)
    return c.json(await protectionOfAll(usable.map(({ repository }) => repository)))
  })

  .patch('/settings', jsonBody(settingsBody), async (c) => {
    const workspaceId = c.var.auth.workspace.id
    const changes = c.req.valid('json')
    await db
      .insert(agentSettings)
      .values({ workspaceId, ...changes })
      .onConflictDoUpdate({ target: agentSettings.workspaceId, set: changes })
    return c.json(await settingsOf(workspaceId))
  })

  /** Keeps agents out of a repository the workspace shows. Doing it twice changes nothing. */
  .post('/excluded-repositories', jsonBody(excludeBody), async (c) => {
    const { user, workspace } = c.var.auth
    const { repository } = await findRepository(c.var.auth, c.req.valid('json').repositoryId)
    await db
      .insert(agentExcludedRepositories)
      .values({
        workspaceId: workspace.id,
        integrationId: repository.integrationId,
        hostId: repository.hostId,
        name: repository.name,
        excludedById: user.id,
      })
      .onConflictDoNothing()
    return c.json(await settingsOf(workspace.id))
  })

  /** Lets agents use it again. Takes the exclusion's id, since the repository may no longer be shown. */
  .delete('/excluded-repositories/:id', async (c) => {
    const id = c.req.param('id')
    const removed = z.uuid().safeParse(id).success
      ? await db
          .delete(agentExcludedRepositories)
          .where(
            and(eq(agentExcludedRepositories.id, id), eq(agentExcludedRepositories.workspaceId, c.var.auth.workspace.id)),
          )
          .returning({ id: agentExcludedRepositories.id })
      : []
    if (removed.length === 0) throw notFound('Exclusion')
    return c.body(null, 204)
  })
