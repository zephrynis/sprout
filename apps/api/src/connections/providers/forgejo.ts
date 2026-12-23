/** Forgejo, including Codeberg. Always self-hosted by someone, so an address must be entered. */
import { z } from 'zod'
import type { ProviderClient } from '../client.ts'
import { ProviderError } from '../client.ts'
import { readPages } from '../pages.ts'
import type { Provider, Repository } from '../registry.ts'
import { isSigned } from '../signatures.ts'
import { forgejoActions } from './forgejo-actions.ts'
import { forgejoPulls } from './forgejo-pulls.ts'

const user = z.object({ id: z.number(), login: z.string() })
const repository = z.object({
  id: z.number(),
  full_name: z.string(),
  html_url: z.string().optional(),
  private: z.boolean(),
  default_branch: z.string().nullish(),
})
const searchResult = z.object({ data: z.array(repository) })

const toRepository = (client: ProviderClient, row: z.infer<typeof repository>): Repository => ({
  id: String(row.id),
  name: row.full_name,
  url: client.ownUrl(row.html_url),
  private: row.private,
  defaultBranch: row.default_branch || null,
})

// An administrator can lower Forgejo's page size, so a short page does not mean the last one.
const paging = { size: ['limit', 50] as [string, number], totalHeader: 'x-total-count' }

export const forgejo: Provider = {
  id: 'forgejo',
  name: 'Forgejo',
  actionsByDefault: true,
  defaultUrl: null,
  apiUrl: (baseUrl) => `${baseUrl}/api/v1`,
  // A scoped token comes first because Forgejo's OAuth has no scopes: it grants everything.
  methods: { personal: ['token', 'oauth'], workspace: ['token'] },
  token: {
    url: (baseUrl) => `${baseUrl}/user/settings/applications`,
    permissions: ['read:repository', 'read:issue', 'read:user'],
    actPermissions: ['write:repository', 'write:issue', 'read:user'],
    hint: 'A token limited to specific repositories cannot include read:user. It still works, but Sprout cannot tell whose it is, and can only list its private repositories.',
  },

  oauth: {
    authorizeUrl: (baseUrl) => `${baseUrl}/login/oauth/authorize`,
    tokenUrl: (baseUrl) => `${baseUrl}/login/oauth/access_token`,
    // Forgejo answers "unauthorized_client" when a refresh token has already been used.
    refusedCodes: ['invalid_grant', 'unauthorized_client'],
    manageUrl: (baseUrl) => `${baseUrl}/user/settings/applications`,
    warning:
      'Forgejo cannot limit what a sign-in may do, so this gives Sprout full access to your account there, including administration if you are an administrator. An access token with only the permissions listed is safer.',
  },

  async check(client) {
    const response = await client.request(`${client.apiUrl}/user`)
    if (response.status === 403) {
      // A token without read:user. Any repository address shows whether it works at all.
      await client.api('/repos/search', { query: { limit: 1 } })
      return {}
    }
    if (response.status !== 200) throw client.failure(response)
    const account = user.safeParse(response.data)
    if (!account.success) throw client.unexpected()
    await client.api('/user/repos', { query: { limit: 1 } })
    return { accountId: String(account.data.id), accountName: account.data.login }
  },

  async probe(client) {
    const { status, data } = await client.request(`${client.apiUrl}/version`)
    // An instance that requires signing in refuses this, still in JSON.
    if (data === null || ![200, 401, 403].includes(status)) {
      throw new ProviderError('unavailable', `No Forgejo API was found at this address (${status}).`)
    }
    return status
  },

  webhook: {
    secret: 'ours',
    events: ['Pull request events', 'Issue comment events', 'Action run events'],
    verify: (headers, body, secret) => isSigned(headers.get('x-forgejo-signature') ?? headers.get('x-gitea-signature'), body, secret),
    pulls(_headers, payload) {
      const event = z
        .object({
          repository: z.object({ id: z.number() }).nullish(),
          pull_request: z.object({ number: z.number() }).nullish(),
          is_pull: z.boolean().nullish(),
          issue: z.object({ number: z.number(), pull_request: z.unknown().optional() }).nullish(),
          run: z.object({ commit_sha: z.string().nullish(), repository: z.object({ id: z.number() }).nullish() }).nullish(),
        })
        .safeParse(payload).data
      const repository = event?.repository ?? event?.run?.repository
      if (!event || !repository) return null
      const issue = event.issue && (event.is_pull || event.issue.pull_request) ? [event.issue.number] : []
      return {
        repositoryId: String(repository.id),
        numbers: event.pull_request ? [event.pull_request.number] : issue,
        sha: event.run?.commit_sha ?? undefined,
      }
    },
  },

  code: {
    ...forgejoPulls,
    ...forgejoActions,
    async listRepositories(client) {
      try {
        const { items, truncated } = await readPages(client, '/user/repos', { ...paging, page: z.array(repository) })
        return { repositories: items.map((row) => toRepository(client, row)), truncated }
      } catch (error) {
        if (!(error instanceof ProviderError) || error.status !== 403) throw error
      }
      // Without read:user there is no list of "my" repositories. Searching finds every public one on
      // the server too, so only private ones can be said to be this token's.
      const { items, truncated } = await readPages(client, '/repos/search', {
        ...paging,
        query: { is_private: 'true' },
        page: searchResult.transform((result) => result.data),
      })
      return {
        repositories: items.map((row) => toRepository(client, row)),
        truncated,
        note: 'This token cannot say whose it is, so only the private repositories it can reach are listed.',
      }
    },
  },
}
