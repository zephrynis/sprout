/**
 * The outside services Sprout can connect to. Each is one file in `providers/`, saying how
 * to sign in and what it can do. A capability is simply there or not: a provider with `code`
 * is a code host, and features ask for the capability rather than naming a provider.
 */
import type { OutboundResponse } from '../outbound.ts'
import type { ProviderClient } from './client.ts'
import type { CodeHost } from './code-host.ts'
import { forgejo } from './providers/forgejo.ts'
import { github } from './providers/github.ts'
import { gitlab } from './providers/gitlab.ts'

/** `oauth`: the person signs in. `app`: an app installed on an account. `token`: one is pasted in. */
export type Method = 'oauth' | 'app' | 'token'
export type OwnerType = 'personal' | 'workspace' | 'installation'

export interface Repository {
  id: string
  /** With its owner, e.g. `zephrynis/sprout`. */
  name: string
  /** Its page, or null if the provider gave an address outside its own site. */
  url: string | null
  private: boolean
  defaultBranch: string | null
}

export interface RepositoryList {
  repositories: Repository[]
  /** True when there are more than Sprout lists. */
  truncated: boolean
  /** Anything the person should know about what is missing. */
  note?: string
}

/** Who a set of credentials belongs to, as far as they are allowed to say. */
export interface Account {
  accountId?: string
  accountName?: string
  scopes?: string
  expiresAt?: Date
}

export interface OAuthEndpoints {
  authorizeUrl(baseUrl: string): string
  tokenUrl(baseUrl: string): string
  scope?: string
  /** Asked for instead when the person also wants to act. Missing where a sign-in cannot be limited. */
  actScope?: string
  /** Error codes that mean the person has to sign in again, rather than that something went wrong. */
  refusedCodes: string[]
  /** Asks the provider to cancel a token. Missing where the provider has no way to. */
  revoke?(client: ProviderClient, app: { clientId: string; clientSecret: string }, token: string): Promise<void>
  /** Where a person can remove Sprout's access by hand. */
  manageUrl(baseUrl: string): string
  /** Shown beside signing in, when it gives Sprout more than it needs. */
  warning?: string
}

export interface AppInstallation {
  id: string
  accountId: string
  accountName: string
  suspended: boolean
  /** What the account has approved, such as `{ contents: 'read' }`. */
  permissions: Record<string, string>
}

export interface AppRegistration {
  config: { clientId: string; appId: string; appSlug: string; appUrl: string }
  secrets: { clientSecret: string; privateKey: string; webhookSecret?: string }
}

export interface AppCredentials {
  appId: string
  privateKey: string
}

/** Signing in as an app that is installed on an account, with its own identity. GitHub only. */
export interface AppSupport {
  /** The form the administrator's browser posts to the provider to create the app. */
  creation(input: {
    baseUrl: string
    organization?: string
    state: string
    public: boolean
    homepage: string
    redirectUrl: string
    callbackUrl: string
    /** Null when the provider could not reach Sprout to deliver events. */
    webhookUrl: string | null
  }): { action: string; manifest: string }
  /** Swaps the code from creating the app for its details. */
  register(client: ProviderClient, code: string): Promise<AppRegistration>
  installUrl(baseUrl: string, slug: string): string
  manageUrl(baseUrl: string, installationId: string): string
  /** Installations the signed-in person can reach, and the repositories in one that they can see. */
  installations(client: ProviderClient): Promise<AppInstallation[]>
  installationRepositories(client: ProviderClient, installationId: string): Promise<RepositoryList>
  /** Asked as the app itself. Null once the app has been uninstalled. */
  installation(client: ProviderClient, app: AppCredentials, installationId: string): Promise<AppInstallation | null>
  /** A short-lived token that can only read, and only the given repositories. */
  installationToken(
    client: ProviderClient,
    app: AppCredentials,
    /** `only`: the permissions to ask for, if not everything that Sprout reads. */
    installation: { installationId: string; repositoryIds: string[]; granted: Record<string, string>; only?: string[] },
  ): Promise<{ token: string; expiresAt: Date }>
  /** What the app has on a repository: what it asks for, and what the account it is installed on has approved. */
  repositoryPermissions(client: ProviderClient, app: AppCredentials, repositoryName: string): Promise<Record<string, string> | null>
  /** How the app differs from what Sprout needs today. */
  missing(client: ProviderClient, app: AppCredentials): Promise<{ permissions: string[]; events: string[] }>
  /** What an account has yet to approve, given what it has. */
  unapproved(granted: Record<string, string>): string[]
  /** Confirms the app's details are accepted. */
  checkApp(client: ProviderClient, app: AppCredentials): Promise<void>
}

/** Which pull requests an event is about, as far as it says. */
export interface PullHint {
  /** The host's id of the repository. */
  repositoryId: string
  numbers: number[]
  /** For events about a commit: pull requests are then found by it. */
  sha?: string
}

export interface WebhookSupport {
  /**
   * Where the secret that signs events comes from. `app`: the installed app sends events for all of
   * its repositories. Otherwise each repository is set up by hand, with a secret that is made by
   * Sprout (`ours`) or by the host (`theirs`).
   */
  secret: 'app' | 'ours' | 'theirs'
  /** What to tick when setting one up by hand. */
  events: string[]
  /** What a secret made by the host looks like. */
  secretPattern?: RegExp
  /** Whether the raw body was signed with the secret. */
  verify(headers: Headers, body: Buffer, secret: string): boolean
  /** Whose connections an event concerns. The event itself is only a hint; their state is then looked up. */
  affected?(headers: Headers, payload: unknown): { installationId?: string; accountId?: string } | null
  /** Which pull requests an event concerns. Likewise only a hint. */
  pulls(headers: Headers, payload: unknown): PullHint | null
}

export interface Provider {
  id: string
  name: string
  /** Null: an address must be entered. */
  defaultUrl: string | null
  apiUrl(baseUrl: string): string
  /** Sign-in methods allowed for each kind of owner. Missing means not allowed. */
  methods: Partial<Record<OwnerType, Method[]>>
  /** Where people create an access token, and what it needs. */
  token: {
    /** With `act`, for a token that may also change pull requests. */
    url(baseUrl: string, act: boolean): string
    permissions: string[]
    actPermissions: string[]
    hint: string
  }
  /** Whether people may act on pull requests before an administrator has said so. */
  actionsByDefault: boolean
  oauth?: OAuthEndpoints
  app?: AppSupport
  webhook?: WebhookSupport
  /** Confirms credentials work and can do what Sprout needs. */
  check(client: ProviderClient): Promise<Account>
  /** Confirms the address is this kind of service, without credentials. */
  probe(client: ProviderClient): Promise<OutboundResponse['status']>
  code?: CodeHost
}

const providers: Provider[] = [github, gitlab, forgejo]

export const listProviders = () => providers

export function findProvider(id: string): Provider {
  const provider = providers.find((candidate) => candidate.id === id)
  if (!provider) throw new Error(`Unknown provider "${id}".`)
  return provider
}

/** Whether a kind of owner may connect this way. Checked when a connection is made and whenever it is used. */
export const allowsMethod = (provider: Provider, owner: OwnerType, method: string) =>
  provider.methods[owner]?.some((allowed) => allowed === method) ?? false
