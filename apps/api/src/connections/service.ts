/** Finding, showing and saving connections: who may see and manage them, and what they are shown. */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, or } from 'drizzle-orm'
import { z } from 'zod'
import { type Auth, requireSession } from '../auth.ts'
import { db } from '../db/client.ts'
import { type ConnectionConfig, connections, integrations, users } from '../db/schema.ts'
import { ApiError, notFound } from '../http.ts'
import { ProviderClient, ProviderError } from './client.ts'
import {
  type Connection,
  type ConnectionSecrets,
  type Integration,
  type LoadedConnection,
  integrationsEnabled,
  loadConnection,
  sealConnection,
} from './credentials.ts'
import type { Transaction } from './lock.ts'
import { type Method, type OwnerType, type Provider, findProvider } from './registry.ts'

/** Installation-wide connections arrive with the first feature that needs them, such as AI keys. */
export const ownerBody = z.enum(['personal', 'workspace'])
export type Owner = z.infer<typeof ownerBody>

/** What someone connects their own account for: to act with it, or only so that Sprout knows whose it is. */
export const accessBody = z.enum(['act', 'identify'])
export const accessConfig = (access: string | null | undefined): ConnectionConfig => {
  const known = accessBody.safeParse(access)
  return known.success ? { access: known.data } : {}
}

// ---------------------------------------------------------------------------
// Permissions

/** Personal connections are managed by that person, a workspace's by its owners. Always from a browser session. */
export function requireManager(auth: Auth, owner: Owner) {
  requireSession(auth)
  if (owner === 'workspace' && auth.role !== 'owner') {
    throw new ApiError(403, 'forbidden', 'Only workspace owners can do this.')
  }
}

const isVisible = (auth: Auth, connection: Connection) =>
  connection.ownerType === 'personal'
    ? connection.userId === auth.user.id
    : connection.ownerType === 'workspace' && connection.workspaceId === auth.workspace.id

/** A connection the person may manage. Someone else's does not seem to exist. */
export async function managedConnection(auth: Auth, id: string): Promise<LoadedConnection> {
  requireSession(auth)
  const loaded = z.uuid().safeParse(id).success ? await loadConnection(id) : null
  if (!loaded || !isVisible(auth, loaded.connection)) throw notFound('Connection')
  requireManager(auth, loaded.connection.ownerType as Owner)
  return loaded
}

/** An integration people may connect to now. */
export async function enabledIntegration(id: string): Promise<{ integration: Integration; provider: Provider }> {
  const [integration] = z.uuid().safeParse(id).success
    ? await db.select().from(integrations).where(and(eq(integrations.id, id), eq(integrations.enabled, true)))
    : []
  if (!integration) throw notFound('Integration')
  return { integration, provider: findProvider(integration.provider) }
}

/** The sign-in methods that are allowed for an owner and have been set up. */
export function usableMethods(provider: Provider, integration: Integration, owner: OwnerType, hasAddress: boolean): Method[] {
  const { clientId, appId } = integration.config
  return (provider.methods[owner] ?? []).filter((method) => {
    if (method === 'token') return true
    if (!hasAddress || !integration.secrets) return false
    return method === 'oauth' ? Boolean(clientId) : Boolean(appId)
  })
}

// ---------------------------------------------------------------------------
// Finding

/** What a provider can do. Features ask for one of these instead of naming a provider. */
export type Capability = 'code'

/** The connections someone's actions may use: their own, and those of the workspace they have open. */
export async function findConnections(auth: Pick<Auth, 'user' | 'workspace'>, capability: Capability, owner?: Owner) {
  if (!integrationsEnabled()) return []
  const personal = and(eq(connections.ownerType, 'personal'), eq(connections.userId, auth.user.id))
  const workspace = and(eq(connections.ownerType, 'workspace'), eq(connections.workspaceId, auth.workspace.id))
  const rows = await db
    .select({ connection: connections, integration: integrations, createdBy: users.name })
    .from(connections)
    .innerJoin(integrations, eq(integrations.id, connections.integrationId))
    .leftJoin(users, eq(users.id, connections.createdById))
    .where(owner === 'personal' ? personal : owner === 'workspace' ? workspace : or(personal, workspace))
    .orderBy(desc(connections.createdAt), connections.id)
  return rows
    .map((row) => ({ ...row, provider: findProvider(row.integration.provider) }))
    .filter(({ provider }) => provider[capability] !== undefined)
}

// ---------------------------------------------------------------------------
// Showing

/** A connection as its manager sees it. Fields are named one by one so a secret is never sent back. */
export const connectionBody = (
  { connection, integration }: Pick<LoadedConnection, 'connection' | 'integration'>,
  createdBy: string | null,
) => ({
  ...connectionSummary({ connection, integration }),
  accountName: connection.accountName,
  /** For a person's own: whether Sprout may act with it. */
  access: connection.ownerType === 'personal' ? (connection.config.access ?? 'act') : null,
  scopes: connection.scopes,
  /** Only for a pasted token. Others are renewed on their own, so their dates would only worry people. */
  expiresAt: connection.method === 'token' ? connection.expiresAt : null,
  /** For an installed app: how many repositories were chosen. */
  repositoryCount: connection.config.repositoryIds?.length ?? null,
  lastError: connection.lastError,
  lastCheckedAt: connection.lastCheckedAt,
  lastUsedAt: connection.lastUsedAt,
  createdBy,
  createdAt: connection.createdAt,
})

/** What members see of a workspace connection they cannot manage: its name and whether it works. */
export const connectionSummary = ({ connection, integration }: Pick<LoadedConnection, 'connection' | 'integration'>) => ({
  id: connection.id,
  name: connection.name,
  method: connection.method,
  status: connection.status,
  integration: {
    id: integration.id,
    name: integration.name,
    provider: integration.provider,
    baseUrl: integration.baseUrl,
    enabled: integration.enabled,
  },
})

export async function showConnection(id: string) {
  const loaded = await loadConnection(id)
  if (!loaded) throw notFound('Connection')
  const { createdById } = loaded.connection
  const [creator] = createdById ? await db.select({ name: users.name }).from(users).where(eq(users.id, createdById)) : []
  return connectionBody(loaded, creator?.name ?? null)
}

// ---------------------------------------------------------------------------
// Saving

/** Turns a provider's refusal into an answer for the person who asked. */
export function asApiError(error: unknown): never {
  if (error instanceof ProviderError) throw new ApiError(400, 'provider_failed', error.message)
  throw error
}

export interface NewCredentials {
  method: Method
  secrets: ConnectionSecrets | null
  accountId?: string
  accountName?: string
  scopes?: string
  expiresAt?: Date
  config?: ConnectionConfig
}

/** Tries credentials out before they are saved. */
export async function verifyCredentials(
  provider: Provider,
  integration: Integration,
  method: 'oauth' | 'token',
  secrets: ConnectionSecrets,
): Promise<NewCredentials> {
  const account = await provider.check(new ProviderClient(provider, integration, secrets.accessToken))
  return { method, secrets, ...account }
}

/** Reconnecting keeps everything linked to a connection, so it has to be the same account. */
export class DifferentAccountError extends Error {}

/** Run inside `savingFor`, with the integration the credentials were tried on. */
export async function replaceCredentials(tx: Transaction, id: string, next: NewCredentials) {
  const [connection] = await tx.select().from(connections).where(eq(connections.id, id)).for('update')
  if (!connection) throw notFound('Connection')
  // Some tokens cannot say whose they are; then there is nothing to compare.
  if (connection.accountId && next.accountId && connection.accountId !== next.accountId) throw new DifferentAccountError()
  await tx
    .update(connections)
    .set({
      ...credentialColumns(connection.id, next),
      accountId: next.accountId ?? connection.accountId,
      accountName: next.accountName ?? connection.accountName,
    })
    .where(eq(connections.id, connection.id))
}

/** Run inside `savingFor`, with the integration the credentials were tried on. */
export async function createConnection(
  tx: Transaction,
  integration: Integration,
  owner: { type: Owner; userId: string; workspaceId: string },
  next: NewCredentials,
  name?: string,
) {
  // Chosen here rather than by the database, because the encrypted secrets are bound to it.
  const id = randomUUID()
  await tx.insert(connections).values({
    id,
    integrationId: integration.id,
    ownerType: owner.type,
    userId: owner.type === 'personal' ? owner.userId : null,
    workspaceId: owner.type === 'workspace' ? owner.workspaceId : null,
    name: name || next.accountName || integration.name,
    accountId: next.accountId ?? null,
    accountName: next.accountName ?? null,
    createdById: owner.userId,
    ...credentialColumns(id, next),
  })
  return id
}

const credentialColumns = (id: string, next: NewCredentials) => ({
  method: next.method,
  secrets: next.secrets ? sealConnection(id, next.secrets) : null,
  scopes: next.scopes ?? null,
  expiresAt: next.expiresAt ?? null,
  config: next.config ?? {},
  status: 'active' as const,
  lastError: null,
  lastCheckedAt: new Date(),
})
