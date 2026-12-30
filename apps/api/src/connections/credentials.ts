/**
 * Stores credentials encrypted, and hands out working access tokens: refreshing them when they
 * are about to run out, and recording on the connection whether they still work.
 *
 * Features call `useConnection` and never see how a connection signs in.
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { aiConnections, connectionAttempts, connections, integrations, repositories } from '../db/schema.ts'
import { ApiError } from '../http.ts'
import { SecretError, type SecretLocation, decryptSecret, encryptSecret, secretKeys, usesCurrentKey } from '../secrets.ts'
import { ProviderClient, ProviderError } from './client.ts'
import { requestTokens } from './oauth.ts'
import { type AppCredentials, type Provider, allowsMethod, findProvider } from './registry.ts'

export type Integration = typeof integrations.$inferSelect
export type Connection = typeof connections.$inferSelect

export interface IntegrationSecrets {
  clientSecret?: string
  privateKey?: string
  webhookSecret?: string
}

export interface ConnectionSecrets {
  accessToken: string
  refreshToken?: string
  /** GitLab wants the address the sign-in returned to again when refreshing. */
  redirectUri?: string
}

// ---------------------------------------------------------------------------
// Encryption

type SecretTable = 'integrations' | 'connections' | 'connection_attempts' | 'repositories' | 'ai_connections'
const location = (table: SecretTable, id: string): SecretLocation => ({ table, column: 'secrets', id })

/** Without a key, integrations are off: nothing is ever stored unencrypted. */
export const integrationsEnabled = () => secretKeys() !== null

export function requireKey() {
  if (!integrationsEnabled()) {
    throw new ApiError(400, 'encryption_key_missing', 'Integrations are off until SPROUT_SECRET_KEY is set for the API.')
  }
}

export const sealIntegration = (id: string, secrets: IntegrationSecrets) =>
  encryptSecret(JSON.stringify(secrets), location('integrations', id))
export const sealConnection = (id: string, secrets: ConnectionSecrets) =>
  encryptSecret(JSON.stringify(secrets), location('connections', id))
export const sealAttempt = (id: string, secrets: ConnectionSecrets) =>
  encryptSecret(JSON.stringify(secrets), location('connection_attempts', id))
export const sealRepository = (id: string, secrets: { webhookSecret: string }) =>
  encryptSecret(JSON.stringify(secrets), location('repositories', id))
export const sealAiKey = (id: string, apiKey: string) => encryptSecret(JSON.stringify({ apiKey }), location('ai_connections', id))

function open<T>(table: SecretTable, id: string, stored: string): T {
  try {
    return JSON.parse(decryptSecret(stored, location(table, id))) as T
  } catch (error) {
    if (!(error instanceof SecretError)) throw error
    console.error(`Secrets of ${table} ${id}: ${error.message}`)
    // Not "rejected": putting the right key back fixes it.
    throw new ProviderError('unavailable', 'Its stored credentials cannot be read with the current encryption key.')
  }
}

export const openIntegration = ({ id, secrets }: Pick<Integration, 'id' | 'secrets'>): IntegrationSecrets =>
  secrets === null ? {} : open('integrations', id, secrets)
export const openRepository = ({ id, secrets }: { id: string; secrets: string | null }): { webhookSecret?: string } =>
  secrets === null ? {} : open('repositories', id, secrets)
export const openAiKey = ({ id, secrets }: { id: string; secrets: string | null }): string | null =>
  secrets === null ? null : open<{ apiKey: string }>('ai_connections', id, secrets).apiKey
export const openAttempt = (id: string, stored: string) => open<ConnectionSecrets>('connection_attempts', id, stored)

/**
 * Run when the API starts: encrypts again whatever uses the previous key. Returns how many were
 * changed. Values that cannot be read are left alone, and reported.
 */
export async function reencryptConnectionSecrets(): Promise<number> {
  if (!secretKeys()) return 0
  return db.transaction(async (tx) => {
    let changed = 0
    for (const [name, table] of [
      ['integrations', integrations],
      ['connections', connections],
      ['connection_attempts', connectionAttempts],
      ['repositories', repositories],
      ['ai_connections', aiConnections],
    ] as const) {
      // Locked, so a token refreshed through another API instance meanwhile is not overwritten.
      const rows = await tx
        .select({ id: table.id, secrets: table.secrets })
        .from(table)
        .where(isNotNull(table.secrets))
        .orderBy(table.id)
        .for('update')
      for (const { id, secrets } of rows) {
        if (secrets === null || usesCurrentKey(secrets)) continue
        try {
          const renewed = encryptSecret(decryptSecret(secrets, location(name, id)), location(name, id))
          await tx.update(table).set({ secrets: renewed }).where(eq(table.id, id))
          changed += 1
        } catch (error) {
          if (!(error instanceof SecretError)) throw error
          console.error(`Secrets of ${name} ${id}: ${error.message}`)
        }
      }
    }
    return changed
  })
}

// ---------------------------------------------------------------------------
// Access tokens

/** Tokens with less than this left are renewed before they are used. */
const RENEW_BEFORE_MS = 5 * 60_000

export interface LoadedConnection {
  connection: Connection
  integration: Integration
  provider: Provider
}

export async function loadConnection(id: string): Promise<LoadedConnection | null> {
  const [row] = await db
    .select({ connection: connections, integration: integrations })
    .from(connections)
    .innerJoin(integrations, eq(integrations.id, connections.integrationId))
    .where(eq(connections.id, id))
  return row ? { ...row, provider: findProvider(row.integration.provider) } : null
}

const expiresSoon = (expiresAt: Date | null) => expiresAt !== null && expiresAt.getTime() < Date.now() + RENEW_BEFORE_MS

interface Access {
  token: string
  /** The stored value it came from, so a result is only recorded if the credentials are still the same. */
  stored: string | null
}

export function appCredentials(integration: Integration): AppCredentials {
  const { privateKey } = openIntegration(integration)
  const { appId } = integration.config
  if (!appId || !privateKey) throw new ProviderError('unavailable', 'The GitHub App has not been set up.')
  return { appId, privateKey }
}

/** Installed apps' tokens last an hour and are quick to get, so they are kept in memory only. */
const appTokens = new Map<string, { token: string; expiresAt: Date; for: string }>()

async function appAccess({ connection, integration, provider }: LoadedConnection, fresh: boolean): Promise<Access> {
  const { installationId, repositoryIds } = connection.config
  if (!provider.app || !installationId || !repositoryIds?.length) {
    throw new ProviderError('unavailable', 'No repositories have been chosen.')
  }
  // Changing the repositories or the app must not leave an older, wider token in use.
  const purpose = JSON.stringify([installationId, repositoryIds, integration.secrets])
  const cached = appTokens.get(connection.id)
  if (!fresh && cached?.for === purpose && !expiresSoon(cached.expiresAt)) return { token: cached.token, stored: null }

  appTokens.delete(connection.id)
  const client = new ProviderClient(provider, integration)
  const app = appCredentials(integration)
  const installation = await provider.app.installation(client, app, installationId)
  if (!installation) throw new ProviderError('rejected', 'The GitHub App has been uninstalled from this account.')
  if (installation.suspended) throw new ProviderError('unavailable', 'The GitHub App is suspended on this account.')
  // Only reading, whatever the app itself may do: people act with their own connection.
  const issued = await provider.app.installationToken(client, app, { installationId, repositoryIds, granted: installation.permissions })
  appTokens.set(connection.id, { ...issued, for: purpose })
  return { token: issued.token, stored: null }
}

/**
 * A token that can read the code of one repository and nothing else, for git to fetch with outside
 * this process. Only an installed app can make one: whatever else a workspace is connected with
 * reaches further than that, so it is never handed out.
 */
export async function repositoryToken({ connection, integration, provider }: LoadedConnection, hostId: string): Promise<string> {
  const { installationId, repositoryIds } = connection.config
  if (connection.method !== 'app' || !provider.app || !installationId || !repositoryIds?.includes(hostId)) {
    throw new ProviderError('unavailable', 'This repository is not connected through an installed app.', 403)
  }
  if (!integration.enabled) throw new ProviderError('unavailable', `${integration.name} is turned off.`)
  const client = new ProviderClient(provider, integration)
  const app = appCredentials(integration)
  const installation = await provider.app.installation(client, app, installationId)
  if (!installation) throw new ProviderError('rejected', 'The GitHub App has been uninstalled from this account.')
  if (!installation.permissions.contents) throw new ProviderError('unavailable', 'The GitHub App may not read code there.', 403)
  const { token } = await provider.app.installationToken(client, app, {
    installationId,
    repositoryIds: [hostId],
    granted: installation.permissions,
    only: ['contents'],
  })
  return token
}

/**
 * Swaps a refresh token for a new pair. Providers cancel a refresh token the moment it is used,
 * so the row is locked throughout: a second request waits, then finds the new token.
 */
async function refresh(id: string, integration: Integration, provider: Provider, rejectedToken?: string): Promise<Access> {
  const outcome = await db.transaction(async (tx): Promise<Access | { error: ProviderError }> => {
    const [row] = await tx.select().from(connections).where(eq(connections.id, id)).for('update')
    if (!row?.secrets) return { error: new ProviderError('unavailable', 'This connection has been removed.') }
    const secrets = open<ConnectionSecrets>('connections', id, row.secrets)
    const current = { token: secrets.accessToken, stored: row.secrets }
    const done = rejectedToken === undefined ? !expiresSoon(row.expiresAt) : secrets.accessToken !== rejectedToken
    if (done) return current

    if (!secrets.refreshToken) {
      return { error: new ProviderError('rejected', `The sign-in to ${provider.name} has ended.`) }
    }
    try {
      const tokens = await requestTokens(provider, integration, openIntegration(integration), {
        grant_type: 'refresh_token',
        refresh_token: secrets.refreshToken,
        ...(secrets.redirectUri ? { redirect_uri: secrets.redirectUri } : {}),
      })
      const stored = sealConnection(id, {
        ...secrets,
        accessToken: tokens.accessToken,
        // A provider that sends no new one expects the old one to be used again.
        refreshToken: tokens.refreshToken ?? secrets.refreshToken,
      })
      await tx
        .update(connections)
        .set({ secrets: stored, expiresAt: tokens.expiresAt ?? null, status: 'active', lastError: null })
        .where(eq(connections.id, id))
      return { token: tokens.accessToken, stored }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      // Out of reach for a moment, but the token in hand has a few minutes left.
      const stillValid = row.expiresAt !== null && row.expiresAt.getTime() > Date.now()
      if (error.kind === 'unavailable' && rejectedToken === undefined && stillValid) return current
      return { error }
    }
  })
  if ('error' in outcome) throw outcome.error
  return outcome
}

function accessTo(loaded: LoadedConnection, options: { fresh?: boolean; rejectedToken?: string } = {}): Promise<Access> {
  const { connection, integration, provider } = loaded
  if (connection.method === 'app') return appAccess(loaded, options.fresh ?? options.rejectedToken !== undefined)
  if (!connection.secrets) throw new ProviderError('unavailable', 'Its credentials are missing.')
  if (connection.method === 'oauth' && (options.rejectedToken !== undefined || expiresSoon(connection.expiresAt))) {
    return refresh(connection.id, integration, provider, options.rejectedToken)
  }
  const { accessToken } = open<ConnectionSecrets>('connections', connection.id, connection.secrets)
  return Promise.resolve({ token: accessToken, stored: connection.secrets })
}

// ---------------------------------------------------------------------------
// Using a connection

/** Only if the credentials are still the ones that were tried; someone may have reconnected meanwhile. */
const unchanged = (id: string, stored: string | null) =>
  and(eq(connections.id, id), stored === null ? isNull(connections.secrets) : eq(connections.secrets, stored))

/** Makes the client for a use that needs its own kind. `renew` gets a new token when one is turned down. */
export type MakeClient = (loaded: LoadedConnection, token: string, renew: (() => Promise<string>) | null) => ProviderClient

/**
 * Runs something with a signed-in client, and records whether the connection worked. Throws `ProviderError`.
 *
 * With `answers`, a refusal (such as 404 or 409) is about what was asked for, so it leaves the
 * connection's status alone, and so does being asked to slow down.
 */
export async function useConnection<T>(
  id: string,
  use: (client: ProviderClient, loaded: LoadedConnection) => Promise<T>,
  { isCheck = false, answers = false, makeClient }: { isCheck?: boolean; answers?: boolean; makeClient?: MakeClient } = {},
): Promise<T> {
  requireKey()
  const loaded = await loadConnection(id)
  if (!loaded) throw new ProviderError('unavailable', 'This connection has been removed.')
  const { connection, integration, provider } = loaded
  if (!integration.enabled) throw new ProviderError('unavailable', `${integration.name} is turned off.`)
  if (!allowsMethod(provider, connection.ownerType, connection.method)) {
    throw new ProviderError('unavailable', `${provider.name} cannot be used this way.`)
  }

  // The provider may have ended a token early. A pasted one cannot be replaced by asking.
  const renewable = connection.method !== 'token'
  let stored = connection.secrets
  let inUse = false
  const attempt = async (access: Access) => {
    stored = access.stored
    inUse = true
    if (!makeClient) return use(new ProviderClient(provider, integration, access.token), loaded)
    const renew = async () => {
      const renewed = await accessTo(loaded, { rejectedToken: access.token })
      stored = renewed.stored
      return renewed.token
    }
    return use(makeClient(loaded, access.token, renewable ? renew : null), loaded)
  }
  try {
    const access = await accessTo(loaded, { fresh: isCheck })
    let result: T
    try {
      result = await attempt(access)
    } catch (error) {
      // Try once more with a new one. A client that renews its own token has already done so, for the one
      // request that was turned down: doing everything again could carry out a change twice.
      if (!(error instanceof ProviderError) || error.kind !== 'rejected' || !renewable || makeClient) throw error
      inUse = false
      result = await attempt(await accessTo(loaded, { rejectedToken: access.token }))
    }
    const now = new Date()
    // "Last used" only needs to be roughly right, so it is written at most once a minute.
    const isStale = !connection.lastUsedAt || connection.lastUsedAt.getTime() < now.getTime() - 60_000
    if (isCheck || isStale || connection.status !== 'active') {
      await db
        .update(connections)
        .set({ status: 'active', lastError: null, lastCheckedAt: now, ...(isCheck ? {} : { lastUsedAt: now }) })
        .where(unchanged(id, stored))
    }
    return result
  } catch (error) {
    const aboutRequest = answers && inUse && error instanceof ProviderError && (error.isAnswer || error.retryAt !== null)
    if (aboutRequest && error.isAnswer && connection.status !== 'active') {
      // It could be asked and it answered, so whatever was wrong with the connection is over.
      await db.update(connections).set({ status: 'active', lastError: null, lastCheckedAt: new Date() }).where(unchanged(id, stored))
    }
    if (error instanceof ProviderError && !aboutRequest) {
      await db
        .update(connections)
        .set({
          status: error.kind === 'rejected' ? 'expired' : 'failing',
          lastError: error.message,
          lastCheckedAt: new Date(),
        })
        .where(unchanged(id, stored))
    }
    throw error
  }
}

/** Tests a connection and records the result, along with anything about the account that changed. */
export async function checkConnection(id: string): Promise<void> {
  try {
    await useConnection(
      id,
      async (client, { connection, provider }) => {
        // Getting an installed app's token has already shown that it works.
        if (connection.method === 'app') return
        const account = await provider.check(client)
        await db
          .update(connections)
          .set({
            accountName: account.accountName ?? connection.accountName,
            ...(connection.method === 'token'
              ? { scopes: account.scopes ?? null, expiresAt: account.expiresAt ?? null }
              : {}),
          })
          .where(eq(connections.id, id))
      },
      { isCheck: true },
    )
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
  }
}

/** A token that works right now, for cancelling it at the provider. */
export async function currentToken(loaded: LoadedConnection): Promise<string> {
  return (await accessTo(loaded)).token
}

export const forgetAppToken = (connectionId: string) => appTokens.delete(connectionId)
