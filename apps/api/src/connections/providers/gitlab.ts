/** GitLab, on gitlab.com or self-managed. */
import { z } from 'zod'
import type { ProviderClient } from '../client.ts'
import { ProviderError } from '../client.ts'
import { readPages } from '../pages.ts'
import type { Provider, Repository } from '../registry.ts'
import { isSigned } from '../signatures.ts'
import { gitlabActions } from './gitlab-actions.ts'
import { gitlabPulls } from './gitlab-pulls.ts'

const user = z.object({ id: z.number(), username: z.string() })
const tokenDetails = z.object({ scopes: z.array(z.string()).optional(), expires_at: z.string().nullish() })
const project = z.object({
  id: z.number(),
  path_with_namespace: z.string(),
  web_url: z.string().optional(),
  visibility: z.string().optional(),
  default_branch: z.string().nullish(),
})

const toRepository = (client: ProviderClient, row: z.infer<typeof project>): Repository => ({
  id: String(row.id),
  name: row.path_with_namespace,
  url: client.ownUrl(row.web_url),
  // "internal" is visible to everyone signed in, but not to the public.
  private: row.visibility !== 'public',
  defaultBranch: row.default_branch ?? null,
})

const listProjects = (client: ProviderClient) =>
  readPages(client, '/projects', {
    query: { membership: 'true', order_by: 'last_activity_at' },
    size: ['per_page', 100],
    page: z.array(project),
  })

export const gitlab: Provider = {
  id: 'gitlab',
  name: 'GitLab',
  // They change real projects and have only been tried against a stand-in, so an administrator has to turn them on.
  actionsByDefault: false,
  defaultUrl: 'https://gitlab.com',
  apiUrl: (baseUrl) => `${baseUrl}/api/v4`,
  methods: { personal: ['oauth', 'token'], workspace: ['token'] },
  token: {
    url: (baseUrl, act) => `${baseUrl}/-/user_settings/personal_access_tokens?name=Sprout&scopes=${act ? 'api' : 'read_api'}`,
    permissions: ['read_api'],
    actPermissions: ['api'],
    hint: 'A project or group access token works too, where your plan includes them.',
  },

  oauth: {
    authorizeUrl: (baseUrl) => `${baseUrl}/oauth/authorize`,
    tokenUrl: (baseUrl) => `${baseUrl}/oauth/token`,
    scope: 'read_api',
    actScope: 'api',
    refusedCodes: ['invalid_grant'],
    async revoke(client, app, token) {
      const response = await client.request(`${client.baseUrl}/oauth/revoke`, {
        method: 'POST',
        authorization: null,
        form: { client_id: app.clientId, client_secret: app.clientSecret, token },
      })
      if (response.status !== 200) throw client.failure(response)
    },
    manageUrl: (baseUrl) => `${baseUrl}/-/user_settings/applications`,
  },

  async check(client) {
    const account = user.safeParse((await client.api('/user')).data)
    if (!account.success) throw client.unexpected()
    // Being able to name the account is not enough: a token may still lack read_api.
    await client.api('/projects', { query: { membership: 'true', per_page: 1 } })

    // Only access tokens can describe themselves; for a signed-in person this answers 401 or 404.
    const about = await client.request(`${client.apiUrl}/personal_access_tokens/self`)
    const details = about.status === 200 ? tokenDetails.safeParse(about.data) : null
    const expires = details?.data?.expires_at ? new Date(details.data.expires_at) : undefined
    return {
      accountId: String(account.data.id),
      accountName: account.data.username,
      scopes: details?.data?.scopes?.join(' '),
      expiresAt: expires && !Number.isNaN(expires.getTime()) ? expires : undefined,
    }
  },

  async probe(client) {
    // Needs a sign-in, and says so in JSON, which is enough to recognise it.
    const { status, data } = await client.request(`${client.apiUrl}/version`)
    if (data === null || ![200, 401, 403].includes(status)) {
      throw new ProviderError('unavailable', `No GitLab API was found at this address (${status}).`)
    }
    return status
  },

  webhook: {
    secret: 'theirs',
    events: ['Comments', 'Merge request events', 'Pipeline events'],
    secretPattern: /^whsec_[A-Za-z0-9+/_-]{16,200}={0,2}$/,
    /** GitLab follows https://www.standardwebhooks.com, which also signs when the event was sent. */
    verify(headers, body, secret) {
      const id = headers.get('webhook-id')
      const sentAt = Number(headers.get('webhook-timestamp'))
      if (!id || !sentAt || Math.abs(Date.now() / 1000 - sentAt) > 5 * 60) return false
      const signed = Buffer.concat([Buffer.from(`${id}.${headers.get('webhook-timestamp')}.`), body])
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
      return (headers.get('webhook-signature') ?? '')
        .split(' ')
        .some((signature) => signature.startsWith('v1,') && isSigned(signature.slice(3), signed, key, 'base64'))
    },
    pulls(_headers, payload) {
      const event = z
        .object({
          object_kind: z.string(),
          project: z.object({ id: z.number() }),
          object_attributes: z.object({ iid: z.number().nullish(), sha: z.string().nullish() }).nullish(),
          merge_request: z.object({ iid: z.number() }).nullish(),
        })
        .safeParse(payload).data
      if (!event) return null
      const { object_kind: kind, object_attributes: about, merge_request: request } = event
      const number = kind === 'merge_request' ? about?.iid : request?.iid
      return {
        repositoryId: String(event.project.id),
        numbers: number ? [number] : [],
        sha: kind === 'pipeline' ? (about?.sha ?? undefined) : undefined,
      }
    },
  },

  code: {
    ...gitlabPulls,
    ...gitlabActions,
    async listRepositories(client) {
      const { items, truncated } = await listProjects(client)
      return { repositories: items.map((row) => toRepository(client, row)), truncated }
    },
  },
}
