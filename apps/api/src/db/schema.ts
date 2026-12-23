import { sql } from 'drizzle-orm'
import {
  boolean,
  type AnyPgColumn,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const id = () => uuid().primaryKey().defaultRandom()
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow()

export const issueStatus = pgEnum('issue_status', ['backlog', 'todo', 'in_progress', 'done'])
export const issuePriority = pgEnum('issue_priority', ['none', 'urgent', 'high', 'medium', 'low'])
export const issueEventType = pgEnum('issue_event_type', [
  'created',
  'assigned',
  'status_changed',
  'labeled',
  'commented',
])

export const workspaceRole = pgEnum('workspace_role', ['owner', 'member'])
export const notificationType = pgEnum('notification_type', ['assignment', 'comment', 'status'])

export const users = pgTable('users', {
  id: id(),
  name: text().notNull(),
  /** Stored lower-cased, so the unique constraint is case-insensitive. */
  email: text().notNull().unique(),
  /** Null for accounts that only sign in through a single sign-on provider. */
  passwordHash: text(),
  /** Administrators manage the whole Sprout instance: sign-in settings and who else is one. */
  isAdmin: boolean().notNull().default(false),
  /** A short handle chosen by the user, unique on the instance. Stored lower-cased. */
  username: text().unique(),
  jobTitle: text(),
  /** When the profile picture last changed; null when there is none. Also keeps its address fresh. */
  avatarUpdatedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
})

/**
 * Profile pictures, kept apart from `users` so they are never loaded by accident. The web app
 * shrinks them before upload, so each is a small square image.
 */
export const userAvatars = pgTable('user_avatars', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  contentType: text().notNull(),
  /** The image file, base64-encoded. */
  data: text().notNull(),
})

/** Settings for the whole instance. There is only ever one row, with id 1. */
export const instanceSettings = pgTable('instance_settings', {
  id: integer().primaryKey().default(1),
  /** Whether anyone may create an account with a new workspace. Invites work either way. */
  allowSignUp: boolean().notNull().default(true),
  /** Whether people may sign in with an email and password. Administrators always can. */
  allowPasswordSignIn: boolean().notNull().default(true),
})

/** Single sign-on providers that speak OpenID Connect, set up by an administrator. */
export const oidcProviders = pgTable('oidc_providers', {
  id: id(),
  /** Appears in the sign-in and callback addresses, so it cannot change once the provider is set up. */
  slug: text().notNull().unique(),
  /** Shown on the sign-in button: "Continue with <name>". */
  name: text().notNull(),
  /** The provider's issuer address; its settings are discovered from there. */
  issuer: text().notNull(),
  clientId: text().notNull(),
  /** Plain text, kept for one more release because the previous version reads it. See client-secrets.ts. */
  clientSecret: text().notNull(),
  /** Null until the API has started with an encryption key. */
  clientSecretEncrypted: text(),
  scopes: text().notNull().default('openid email profile'),
  enabled: boolean().notNull().default(true),
  /** Whether someone with no Sprout account yet gets one on first sign-in. */
  createAccounts: boolean().notNull().default(true),
  createdAt: createdAt(),
})

/** Links a Sprout account to the person's identity at a provider (the token's `sub`). */
export const userIdentities = pgTable(
  'user_identities',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    providerId: uuid()
      .notNull()
      .references(() => oidcProviders.id, { onDelete: 'cascade' }),
    subject: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.providerId, table.subject)],
)

/** A single sign-on attempt in progress, between leaving for the provider and coming back. */
export const oidcLogins = pgTable('oidc_logins', {
  id: id(),
  stateHash: text().notNull().unique(),
  providerId: uuid()
    .notNull()
    .references(() => oidcProviders.id, { onDelete: 'cascade' }),
  codeVerifier: text().notNull(),
  nonce: text().notNull(),
  /** In-app address to land on afterwards. */
  redirectTo: text(),
  /** Invite the person was following, so a new account joins that workspace. */
  inviteToken: text(),
  /** Set when someone already signed in is linking the provider to their account, rather than signing in. */
  linkUserId: uuid().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
})

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  createdAt: createdAt(),
})

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Owners can invite and remove people; members cannot. */
    role: workspaceRole().notNull().default('member'),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] })],
)

/** A link that lets whoever opens it join the workspace, until it expires or is revoked (deleted). */
export const workspaceInvites = pgTable('workspace_invites', {
  id: id(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** SHA-256 of the token in the link; the token itself is only shown once, when created. */
  tokenHash: text().notNull().unique(),
  createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: createdAt(),
})

export const sessions = pgTable('sessions', {
  id: id(),
  /** SHA-256 of the cookie value, so a leaked database cannot be used to sign in. */
  tokenHash: text().notNull().unique(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  /** The browser's User-Agent when it signed in, so people can recognise their devices. */
  userAgent: text(),
  /** The address the session was last used from, as reported by the proxy in front of the API. */
  ipAddress: text(),
  lastActiveAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
})

/** Personal access tokens: let scripts and MCP clients act as a user in one workspace. */
export const apiTokens = pgTable('api_tokens', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** A label chosen by the user, e.g. the client it is for. */
  name: text().notNull(),
  /** SHA-256 of the token; the token itself is only shown once, when created. */
  tokenHash: text().notNull().unique(),
  lastUsedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
})

/**
 * Apps that have registered to sign people in through OAuth, such as an MCP client. Anyone
 * can register one; it gets no access until a user approves it.
 */
export const oauthClients = pgTable('oauth_clients', {
  /** Doubles as the OAuth `client_id`. */
  id: id(),
  name: text().notNull(),
  redirectUris: jsonb().$type<string[]>().notNull(),
  createdAt: createdAt(),
})

/** Authorization codes: handed to an app after the user approves it, and swapped once for tokens. */
export const oauthCodes = pgTable('oauth_codes', {
  id: id(),
  codeHash: text().notNull().unique(),
  clientId: uuid()
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  redirectUri: text().notNull(),
  /** PKCE: the SHA-256 of a secret only the app that started the sign-in knows. */
  codeChallenge: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: createdAt(),
})

/**
 * An app's access to one workspace as one user. Holds the current access and refresh token
 * (as hashes); refreshing replaces both. Deleting the row disconnects the app.
 */
export const oauthGrants = pgTable('oauth_grants', {
  id: id(),
  clientId: uuid()
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  accessTokenHash: text().notNull().unique(),
  accessExpiresAt: timestamp({ withTimezone: true }).notNull(),
  refreshTokenHash: text().notNull().unique(),
  refreshExpiresAt: timestamp({ withTimezone: true }).notNull(),
  lastUsedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
})

export const connectionOwner = pgEnum('connection_owner', ['personal', 'workspace', 'installation'])
export const connectionStatus = pgEnum('connection_status', ['active', 'failing', 'expired'])

/** Settings of an integration that are not secret. All are empty until sign-in has been set up. */
export interface IntegrationConfig {
  /** The OAuth application's or GitHub App's client ID. */
  clientId?: string
  /** GitHub App only. */
  appId?: string
  appSlug?: string
  /** GitHub App only: its page on GitHub. */
  appUrl?: string
}

/** An outside service an administrator has turned on, such as GitHub or a Forgejo at some address. */
export const integrations = pgTable(
  'integrations',
  {
    id: id(),
    /** Which provider in `connections/registry.ts` knows how to talk to it. */
    provider: text().notNull(),
    name: text().notNull(),
    /** Where people open it, without a trailing slash. */
    baseUrl: text().notNull(),
    /** Lets requests to it reach a private network address, and use plain http. */
    allowPrivateNetwork: boolean().notNull().default(false),
    config: jsonb().$type<IntegrationConfig>().notNull().default({}),
    /** Encrypted: the client secret, private key and webhook secret. See `connections/credentials.ts`. */
    secrets: text(),
    enabled: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.provider, table.baseUrl)],
)

/** What a connection through an installed GitHub App covers. */
export interface ConnectionConfig {
  installationId?: string
  /** Only these repositories may be read, even if the app was given more. */
  repositoryIds?: string[]
}

/** One person's or one workspace's access to an integration. */
export const connections = pgTable(
  'connections',
  {
    id: id(),
    integrationId: uuid()
      .notNull()
      .references(() => integrations.id, { onDelete: 'cascade' }),
    ownerType: connectionOwner().notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid().references(() => workspaces.id, { onDelete: 'cascade' }),
    /** How it signs in: `token`, `oauth` or `app`. */
    method: text().notNull(),
    /** Shown in lists; can be changed. */
    name: text().notNull(),
    /** Who it is at the provider. Null when the credentials are not allowed to say. */
    accountId: text(),
    accountName: text(),
    scopes: text(),
    config: jsonb().$type<ConnectionConfig>().notNull().default({}),
    /** Encrypted: the access and refresh token. Null for an installed app, whose tokens are never stored. */
    secrets: text(),
    /** When the access token expires, if it does. */
    expiresAt: timestamp({ withTimezone: true }),
    status: connectionStatus().notNull().default('active'),
    /** Why it is not working, in words for the person who manages it. */
    lastError: text(),
    lastCheckedAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [
    index().on(table.integrationId),
    index().on(table.userId),
    index().on(table.workspaceId),
    // One connection per installed app in a workspace, even when two owners choose repositories at once.
    uniqueIndex('connections_installation_unique')
      .on(table.integrationId, table.workspaceId, sql`(${table.config} ->> 'installationId')`)
      .where(sql`${table.method} = 'app'`),
    check(
      'connections_owner_check',
      sql`case ${table.ownerType}
        when 'personal' then ${table.userId} is not null and ${table.workspaceId} is null
        when 'workspace' then ${table.workspaceId} is not null and ${table.userId} is null
        else ${table.userId} is null and ${table.workspaceId} is null
      end`,
    ),
  ],
)

/** An OAuth sign-in or GitHub App setup in progress. Each can be finished once, by whoever started it. */
export const connectionAttempts = pgTable('connection_attempts', {
  id: id(),
  /** SHA-256 of the value the provider sends back, which is what identifies the attempt. */
  stateHash: text().notNull().unique(),
  integrationId: uuid()
    .notNull()
    .references(() => integrations.id, { onDelete: 'cascade' }),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** `connect`, `install`, `choose` or `create-app`; see `connections/attempts.ts`. */
  purpose: text().notNull(),
  ownerType: connectionOwner(),
  workspaceId: uuid().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** Set when reconnecting. */
  connectionId: uuid().references(() => connections.id, { onDelete: 'cascade' }),
  codeVerifier: text(),
  redirectUri: text(),
  /** Encrypted: the person's own token while they choose repositories. Never copied to a connection. */
  secrets: text(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
})

export const teams = pgTable(
  'teams',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /**
     * The team's ID, chosen by its creator: 2 to 10 upper-case letters and digits, unique in
     * the workspace. It prefixes issue keys (`ENG` in `ENG-142`) and appears in URLs.
     */
    key: text().notNull(),
    icon: text().notNull().default('flag'),
    color: text().notNull().default('#22d3ee'),
    /** The number the team's next issue will get. */
    nextIssueNumber: integer().notNull().default(1),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.workspaceId, table.key)],
)

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
)

export const labels = pgTable(
  'labels',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text().notNull(),
  },
  (table) => [unique().on(table.workspaceId, table.name)],
)

export const projects = pgTable(
  'projects',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    description: text().notNull().default(''),
    /** One of: planned, in_progress, completed, cancelled. */
    status: text().notNull().default('planned'),
    /** Who is responsible for the project; cleared if their account is deleted. */
    leadId: uuid().references(() => users.id, { onDelete: 'set null' }),
    targetDate: date(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.workspaceId, table.name)],
)

/**
 * The teams a project belongs to, so it shows under each of them. A project is also linked
 * to a team the first time one of that team's issues is added to it.
 */
export const projectTeams = pgTable(
  'project_teams',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.teamId] })],
)

export const issues = pgTable(
  'issues',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    /** Team key plus the issue's number within the team, e.g. `ENG-142`. */
    key: text().notNull(),
    title: text().notNull(),
    description: text().notNull().default(''),
    status: issueStatus().notNull().default('todo'),
    priority: issuePriority().notNull().default('none'),
    assigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    projectId: uuid().references(() => projects.id, { onDelete: 'set null' }),
    /** Calendar date with no time or zone, as `YYYY-MM-DD`. */
    deadline: date({ mode: 'string' }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.workspaceId, table.key), index().on(table.teamId)],
)

export const issueLabels = pgTable(
  'issue_labels',
  {
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    labelId: uuid()
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.labelId] })],
)

export interface Attachment {
  name: string
  /** Size in bytes. */
  size: number
}

/** An issue's timeline: property changes, comments, and replies to comments. */
export const issueEvents = pgTable(
  'issue_events',
  {
    id: id(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    /** Set on a reply: the comment it answers. Replies are always `commented` events. */
    parentId: uuid().references((): AnyPgColumn => issueEvents.id, { onDelete: 'cascade' }),
    type: issueEventType().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Display text for what the event points at: the new status, assignee or label. */
    target: text(),
    body: text(),
    /** File details only; nothing is uploaded yet. */
    attachments: jsonb().$type<Attachment[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.issueId)],
)

/** One entry in a person's inbox, pointing at the timeline event that caused it. */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Who the notification is for. */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    eventId: uuid()
      .notNull()
      .references(() => issueEvents.id, { onDelete: 'cascade' }),
    type: notificationType().notNull(),
    /** Null while unread. */
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.userId, table.createdAt)],
)
