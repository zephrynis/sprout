/**
 * GitHub, on github.com or an Enterprise Server.
 *
 * Sprout uses a GitHub App rather than a plain OAuth app: people sign in through it, and a
 * workspace can install it on an account and choose which repositories it may read.
 */
import { createPrivateKey } from 'node:crypto'
import { SignJWT } from 'jose'
import { z } from 'zod'
import type { ProviderClient } from '../client.ts'
import { ProviderError } from '../client.ts'
import { readPages } from '../pages.ts'
import { isSigned } from '../signatures.ts'
import type { AppCredentials, Provider, Repository, RepositoryList } from '../registry.ts'
import { NEEDED_TO_ACT, describePermission, githubActions, lacking } from './github-actions.ts'
import { githubAgents } from './github-agents.ts'
import { githubPublishing } from './github-publishing.ts'
import { githubReviewing } from './github-reviewing.ts'
import { githubPulls, repoPath } from './github-pulls.ts'

const user = z.object({ id: z.number(), login: z.string() })
const repository = z.object({
  id: z.number(),
  full_name: z.string(),
  html_url: z.string().optional(),
  private: z.boolean(),
  default_branch: z.string().nullish(),
})
const installation = z.object({
  id: z.number(),
  account: z.object({ id: z.number(), login: z.string().optional(), slug: z.string().optional() }),
  suspended_at: z.string().nullish(),
  permissions: z.record(z.string(), z.string()).nullish(),
})
const registration = z.object({
  id: z.number(),
  slug: z.string(),
  client_id: z.string(),
  client_secret: z.string(),
  pem: z.string(),
  webhook_secret: z.string().nullish(),
})
const installationToken = z.object({ token: z.string(), expires_at: z.string() })

const toRepository = (client: ProviderClient, row: z.infer<typeof repository>): Repository => ({
  id: String(row.id),
  name: row.full_name,
  url: client.ownUrl(row.html_url),
  private: row.private,
  defaultBranch: row.default_branch ?? null,
})

const toInstallation = (row: z.infer<typeof installation>) => ({
  id: String(row.id),
  accountId: String(row.account.id),
  accountName: row.account.login ?? row.account.slug ?? String(row.account.id),
  suspended: Boolean(row.suspended_at),
  permissions: row.permissions ?? {},
})

/**
 * What the app asks for. Writing is only ever done with a person's own sign-in, which can do no
 * more than that person can; background work is limited to reading below.
 */
const PERMISSIONS = { metadata: 'read', checks: 'read', statuses: 'read', issues: 'read', ...NEEDED_TO_ACT }

/** All that background work may do. An installation's token is narrowed to these, even if the app can do more. */
const READS = ['metadata', 'contents', 'pull_requests', 'checks', 'statuses', 'issues']

/** Both lists of an installation's repositories wrap them in an object. */
async function wrappedRepositories(client: ProviderClient, path: string): Promise<RepositoryList> {
  const { items, truncated } = await readPages(client, path, {
    size: ['per_page', 100],
    page: z.object({ repositories: z.array(repository) }).transform((page) => page.repositories),
  })
  return { repositories: items.map((row) => toRepository(client, row)), truncated }
}

async function listInstallations(client: ProviderClient) {
  const { items, truncated } = await readPages(client, '/user/installations', {
    size: ['per_page', 100],
    page: z.object({ installations: z.array(installation) }).transform((page) => page.installations),
  })
  return { installations: items.map(toInstallation), truncated }
}

/** Signs in as the app itself, which takes a short-lived token made with its private key. */
async function asApp({ appId, privateKey }: AppCredentials) {
  const now = Math.floor(Date.now() / 1000)
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(appId)
    // A minute in the past allows for a clock that runs a little fast.
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 540)
    // GitHub's keys are PKCS #1, which createPrivateKey reads and jose's own import does not.
    .sign(createPrivateKey(privateKey))
  return { authorization: `Bearer ${token}` }
}

/** What the app has to hear about for pull requests to be up to date at once. */
const EVENTS = [
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'pull_request_review_thread',
  'issue_comment',
  'check_run',
  'status',
]

const isGitHubCom = (baseUrl: string) => new URL(baseUrl).host === 'github.com'

export const github: Provider = {
  id: 'github',
  name: 'GitHub',
  actionsByDefault: true,
  defaultUrl: 'https://github.com',
  apiUrl(baseUrl) {
    if (isGitHubCom(baseUrl)) return 'https://api.github.com'
    const { host } = new URL(baseUrl)
    // GitHub Enterprise Cloud with its own address, as opposed to a self-hosted Enterprise Server.
    return host.endsWith('.ghe.com') ? `https://api.${host}` : `${baseUrl}/api/v3`
  },
  methods: { personal: ['oauth', 'token'], workspace: ['app', 'token'] },
  token: {
    url: (baseUrl) => `${baseUrl}/settings/personal-access-tokens/new`,
    permissions: ['Metadata: read-only', 'Contents: read-only', 'Pull requests: read-only', 'Commit statuses: read-only'],
    actPermissions: ['Metadata: read-only', 'Contents: read and write', 'Pull requests: read and write', 'Commit statuses: read-only', 'Actions: read and write'],
    hint: 'Create a fine-grained token, choose the repositories, and give it these repository permissions. An organisation may have to approve it first.',
  },

  oauth: {
    authorizeUrl: (baseUrl) => `${baseUrl}/login/oauth/authorize`,
    tokenUrl: (baseUrl) => `${baseUrl}/login/oauth/access_token`,
    // A GitHub App has permissions instead of scopes.
    refusedCodes: ['bad_refresh_token', 'bad_verification_code', 'invalid_grant'],
    async revoke(client, app, token) {
      const response = await client.request(`${client.apiUrl}/applications/${encodeURIComponent(app.clientId)}/token`, {
        method: 'DELETE',
        authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`,
        json: { access_token: token },
      })
      if (response.status !== 204) throw client.failure(response)
    },
    manageUrl: (baseUrl) => `${baseUrl}/settings/apps/authorizations`,
  },

  async check(client) {
    const response = await client.api('/user')
    const account = user.safeParse(response.data)
    if (!account.success) throw client.unexpected()
    const expires = response.headers['github-authentication-token-expiration']
    // For example "2027-03-18 19:49:22 UTC", or with an offset such as "-0700".
    const expiresAt = typeof expires === 'string' ? new Date(expires) : undefined
    const scopes = response.headers['x-oauth-scopes']
    return {
      accountId: String(account.data.id),
      accountName: account.data.login,
      // Only classic tokens have scopes.
      scopes: typeof scopes === 'string' && scopes ? scopes : undefined,
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : undefined,
    }
  },

  async probe(client) {
    const { status, data } = await client.request(`${client.apiUrl}/meta`)
    if (data === null || ![200, 401, 403].includes(status)) {
      throw new ProviderError('unavailable', `No GitHub API was found at this address (${status}).`)
    }
    return status
  },

  code: {
    ...githubPulls,
    ...githubActions,
    agents: githubAgents,
    publishing: githubPublishing,
    reviewing: githubReviewing,
    async listRepositories(client, method) {
      if (method === 'app') return wrappedRepositories(client, '/installation/repositories')
      if (method === 'token') {
        const { items, truncated } = await readPages(client, '/user/repos', {
          query: { sort: 'pushed' },
          size: ['per_page', 100],
          page: z.array(repository),
        })
        return { repositories: items.map((row) => toRepository(client, row)), truncated }
      }
      // Signed in through the app: what it can read is decided by where it is installed.
      const { installations, truncated } = await listInstallations(client)
      const lists: RepositoryList[] = []
      for (const { id, suspended } of installations) {
        if (!suspended) lists.push(await wrappedRepositories(client, `/user/installations/${id}/repositories`))
      }
      return {
        repositories: lists.flatMap((list) => list.repositories),
        // An installation that is not listed can have repositories too.
        truncated: truncated || lists.some((list) => list.truncated),
        note:
          installations.length === 0
            ? 'The GitHub App is not installed on any account you can reach, so there is nothing for it to list yet.'
            : undefined,
      }
    },
  },

  app: {
    creation({ baseUrl, organization, state, homepage, redirectUrl, callbackUrl, webhookUrl, public: isPublic }) {
      const owner = organization ? `/organizations/${encodeURIComponent(organization)}` : ''
      return {
        action: `${baseUrl}${owner}/settings/apps/new?state=${encodeURIComponent(state)}`,
        manifest: JSON.stringify({
          // Names are unique across GitHub and at most 34 characters. It can be edited before creating.
          name: `Sprout ${new URL(homepage).hostname}`.slice(0, 34),
          url: homepage,
          redirect_url: redirectUrl,
          callback_urls: [callbackUrl],
          public: isPublic,
          default_permissions: PERMISSIONS,
          // Installation and authorization events always arrive, without asking for them. Without an address
          // to send any to, GitHub is not asked for the others either.
          default_events: webhookUrl ? EVENTS : [],
          ...(webhookUrl ? { hook_attributes: { url: webhookUrl, active: true } } : {}),
        }),
      }
    },

    async register(client, code) {
      const { data } = await client.api(`/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST' })
      const parsed = registration.safeParse(data)
      if (!parsed.success) throw client.unexpected()
      const app = parsed.data
      return {
        config: {
          clientId: app.client_id,
          appId: String(app.id),
          appSlug: app.slug,
          appUrl: `${client.baseUrl}/${isGitHubCom(client.baseUrl) ? 'apps' : 'github-apps'}/${encodeURIComponent(app.slug)}`,
        },
        secrets: {
          clientSecret: app.client_secret,
          privateKey: app.pem,
          ...(app.webhook_secret ? { webhookSecret: app.webhook_secret } : {}),
        },
      }
    },

    installUrl: (baseUrl, slug) =>
      `${baseUrl}/${isGitHubCom(baseUrl) ? 'apps' : 'github-apps'}/${encodeURIComponent(slug)}/installations/new`,
    // Works for organisations too: GitHub sends their owners on to the organisation's page.
    manageUrl: (baseUrl, installationId) => `${baseUrl}/settings/installations/${encodeURIComponent(installationId)}`,

    installations: async (client) => (await listInstallations(client)).installations,
    installationRepositories: (client, id) =>
      wrappedRepositories(client, `/user/installations/${encodeURIComponent(id)}/repositories`),

    async installation(client, app, installationId) {
      const response = await client.request(
        `${client.apiUrl}/app/installations/${encodeURIComponent(installationId)}`,
        await asApp(app),
      )
      if (response.status === 404) return null
      if (response.status !== 200) throw appFailure(client, response.status) ?? client.failure(response)
      const parsed = installation.safeParse(response.data)
      if (!parsed.success) throw client.unexpected()
      return toInstallation(parsed.data)
    },

    async installationToken(client, app, { installationId, repositoryIds, granted, only = READS }) {
      // Asking for a permission the account has not approved is refused, so leave those out.
      const permissions = Object.fromEntries(READS.filter((name) => granted[name] && only.includes(name)).map((name) => [name, 'read']))
      const response = await client.request(
        `${client.apiUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
        { method: 'POST', json: { repository_ids: repositoryIds.map(Number), permissions: { metadata: 'read', ...permissions } }, ...(await asApp(app)) },
      )
      if (response.status === 404) throw new ProviderError('rejected', 'The GitHub App is no longer installed there.', 404)
      if (response.status === 403) throw new ProviderError('unavailable', 'The GitHub App is suspended there.', 403)
      if (response.status === 422) {
        throw new ProviderError('unavailable', 'The GitHub App can no longer read some of the chosen repositories. Choose them again.', 422)
      }
      if (response.status !== 201) throw appFailure(client, response.status) ?? client.failure(response)
      const parsed = installationToken.safeParse(response.data)
      if (!parsed.success) throw client.unexpected()
      return { token: parsed.data.token, expiresAt: new Date(parsed.data.expires_at) }
    },

    async repositoryPermissions(client, app, name) {
      const response = await client.request(`${client.apiUrl}${repoPath({ name, hostId: '' })}/installation`, await asApp(app))
      if (response.status === 404) return null
      if (response.status !== 200) throw appFailure(client, response.status) ?? client.failure(response)
      const parsed = installation.safeParse(response.data)
      if (!parsed.success) throw client.unexpected()
      return parsed.data.permissions ?? {}
    },

    unapproved: (granted) =>
      lacking(PERMISSIONS, granted).map((name) => describePermission(name, PERMISSIONS[name as keyof typeof PERMISSIONS])),

    async missing(client, app) {
      const response = await client.request(`${client.apiUrl}/app`, await asApp(app))
      if (response.status !== 200) throw appFailure(client, response.status) ?? client.failure(response)
      const parsed = z.object({ permissions: z.record(z.string(), z.string()), events: z.array(z.string()) }).safeParse(response.data)
      if (!parsed.success) throw client.unexpected()
      return {
        permissions: lacking(PERMISSIONS, parsed.data.permissions).map((name) => describePermission(name, PERMISSIONS[name as keyof typeof PERMISSIONS])),
        events: EVENTS.filter((event) => !parsed.data.events.includes(event)),
      }
    },

    async checkApp(client, app) {
      const response = await client.request(`${client.apiUrl}/app`, await asApp(app))
      if (response.status !== 200) throw appFailure(client, response.status) ?? client.failure(response)
    },
  },

  webhook: {
    secret: 'app',
    events: EVENTS,
    verify: (headers, body, secret) => isSigned(/^sha256=([0-9a-f]{64})$/.exec(headers.get('x-hub-signature-256') ?? '')?.[1], body, secret),
    affected(headers, payload) {
      const id = z.object({ id: z.number() })
      switch (headers.get('x-github-event')) {
        // Uninstalled, suspended, unsuspended, or given different repositories.
        case 'installation':
        case 'installation_repositories': {
          const parsed = z.object({ installation: id }).safeParse(payload)
          return parsed.success ? { installationId: String(parsed.data.installation.id) } : null
        }
        // Someone withdrew their own sign-in.
        case 'github_app_authorization': {
          const parsed = z.object({ sender: id }).safeParse(payload)
          return parsed.success ? { accountId: String(parsed.data.sender.id) } : null
        }
        default:
          return null
      }
    },
    pulls(headers, payload) {
      const event = pullEvent.safeParse(payload).data
      if (!event || !EVENTS.includes(headers.get('x-github-event') ?? '')) return null
      const issue = event.issue?.pull_request ? [event.issue.number] : []
      return {
        repositoryId: String(event.repository.id),
        numbers: [...(event.pull_request ? [event.pull_request.number] : []), ...issue],
        // GitHub leaves out the pull requests of forks, so checks are always matched by commit.
        sha: event.check_run?.head_sha ?? event.sha ?? undefined,
      }
    },
  },
}

const pullEvent = z.object({
  repository: z.object({ id: z.number() }),
  pull_request: z.object({ number: z.number() }).optional(),
  /** Comments on ordinary issues arrive too, without this mark. */
  issue: z.object({ number: z.number(), pull_request: z.unknown().optional() }).optional(),
  check_run: z.object({ head_sha: z.string() }).optional(),
  sha: z.string().nullish(),
})

/** A 401 here is about the app's own key, not about anyone's connection, so it is not a reason to reconnect. */
function appFailure(client: ProviderClient, status: number) {
  if (status !== 401 && status !== 404) return null
  return new ProviderError(
    'unavailable',
    `${client.provider.name} does not accept the GitHub App's key. An administrator may need to create the app again.`,
    status,
  )
}
