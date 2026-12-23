/** GitLab, on gitlab.com or self-managed. */
import { z } from 'zod'
import type { ProviderClient } from '../client.ts'
import { ProviderError } from '../client.ts'
import { readPages } from '../pages.ts'
import type { Provider, Repository } from '../registry.ts'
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
  defaultUrl: 'https://gitlab.com',
  apiUrl: (baseUrl) => `${baseUrl}/api/v4`,
  methods: { personal: ['oauth', 'token'], workspace: ['token'] },
  token: {
    url: (baseUrl) => `${baseUrl}/-/user_settings/personal_access_tokens?name=Sprout&scopes=read_api`,
    permissions: ['read_api'],
    hint: 'A project or group access token works too, where your plan includes them.',
  },

  oauth: {
    authorizeUrl: (baseUrl) => `${baseUrl}/oauth/authorize`,
    tokenUrl: (baseUrl) => `${baseUrl}/oauth/token`,
    scope: 'read_api',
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

  code: {
    ...gitlabPulls,
    async listRepositories(client) {
      const { items, truncated } = await listProjects(client)
      return { repositories: items.map((row) => toRepository(client, row)), truncated }
    },
  },
}
