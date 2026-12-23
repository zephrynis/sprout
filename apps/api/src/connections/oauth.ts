/** The parts of OAuth every provider shares: where to send people, and swapping codes for tokens. */
import { createHash } from 'node:crypto'
import type { Context } from 'hono'
import { z } from 'zod'
import type { integrations } from '../db/schema.ts'
import { publicOrigin } from '../routes/oauth.ts'
import { ProviderClient, ProviderError } from './client.ts'
import type { Provider } from './registry.ts'

type Integration = typeof integrations.$inferSelect

/**
 * Sprout's own address, for providers to send people and events back to. Null when it is not
 * known for certain: a refresh later has no request to work it out from, and guessing from
 * request headers is only good enough for development.
 */
export function returnOrigin(c: Context) {
  if (!process.env.PUBLIC_URL?.trim() && process.env.NODE_ENV === 'production') return null
  return publicOrigin(c)
}

/** Each integration has its own, so one server cannot answer for another. */
export const callbackAddress = (origin: string, integrationId: string) => `${origin}/api/connect/${integrationId}/callback`

export interface Tokens {
  accessToken: string
  refreshToken?: string
  expiresAt?: Date
  scopes?: string
}

const tokenAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  expires_in: z.number().nullish(),
  scope: z.string().nullish(),
})

export function authorizationUrl(
  provider: Provider,
  integration: Integration,
  { state, codeVerifier, redirectUri, act }: { state: string; codeVerifier: string; redirectUri: string; act: boolean },
) {
  const url = new URL(provider.oauth!.authorizeUrl(integration.baseUrl))
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', integration.config.clientId!)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  const scope = (act && provider.oauth!.actScope) || provider.oauth!.scope
  if (scope) url.searchParams.set('scope', scope)
  url.searchParams.set('code_challenge', createHash('sha256').update(codeVerifier).digest('base64url'))
  url.searchParams.set('code_challenge_method', 'S256')
  return url.href
}

/** Swaps a code or a refresh token for tokens. A refusal that needs a new sign-in is `rejected`. */
export async function requestTokens(
  provider: Provider,
  integration: Integration,
  { clientSecret }: { clientSecret?: string },
  grant: Record<string, string>,
): Promise<Tokens> {
  const { clientId } = integration.config
  if (!provider.oauth || !clientId || !clientSecret) {
    throw new ProviderError('unavailable', `Signing in to ${integration.name} is not set up any more.`)
  }
  const client = new ProviderClient(provider, integration)
  const response = await client.request(provider.oauth.tokenUrl(integration.baseUrl), {
    method: 'POST',
    form: { client_id: clientId, client_secret: clientSecret, ...grant },
  })
  // GitHub reports errors with a 200, so look at the body first.
  const parsed = tokenAnswer.safeParse(response.data)
  if (response.status < 300 && parsed.success) {
    const { access_token, refresh_token, expires_in, scope } = parsed.data
    return {
      accessToken: access_token,
      refreshToken: refresh_token ?? undefined,
      expiresAt: expires_in ? new Date(Date.now() + expires_in * 1000) : undefined,
      scopes: scope || undefined,
    }
  }
  const code = z.object({ error: z.string() }).safeParse(response.data).data?.error
  if (code && provider.oauth.refusedCodes.includes(code)) {
    throw new ProviderError('rejected', `The sign-in to ${provider.name} has ended.`)
  }
  if (response.status === 401 || code === 'invalid_client' || code === 'incorrect_client_credentials') {
    throw new ProviderError(
      'unavailable',
      `${provider.name} does not accept Sprout's client ID and secret. An administrator has to correct them.`,
    )
  }
  if (response.status < 300 || code) throw new ProviderError('unavailable', `${provider.name} refused the sign-in.`)
  throw client.failure(response)
}
