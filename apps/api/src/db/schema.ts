import { sql } from 'drizzle-orm'
import {
  bigint,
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
import type { Theme } from '../theme.ts'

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
  'parent_set',
  'parent_removed',
  'mentioned',
  'blocked_by_added',
  'blocked_by_removed',
  'blocking_added',
  'blocking_removed',
  'related_added',
  'related_removed',
])
export const issueRelationType = pgEnum('issue_relation_type', ['blocks', 'related'])

export const workspaceRole = pgEnum('workspace_role', ['owner', 'member', 'guest'])
export const notificationType = pgEnum('notification_type', ['assignment', 'comment', 'status', 'pull_request', 'agent', 'mention'])

export const users = pgTable('users', {
  id: id(),
  name: text().notNull(),
  /** Stored lower-cased, so the unique constraint is case-insensitive. */
  email: text().notNull().unique(),
  /** Null for accounts that only sign in through a single sign-on provider. */
  passwordHash: text(),
  /** Administrators manage the whole Sprout instance: sign-in settings and who else is one. */
  isAdmin: boolean().notNull().default(false),
  /** A short handle, unique on the instance. Made from the name at first, and changed by the user. Stored lower-cased. */
  username: text().notNull().unique(),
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
  /** Whether workspace owners may show a project to anyone on the internet. */
  allowPublicProjects: boolean().notNull().default(false),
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
  /** What whoever uses it becomes: `member` or `guest`. */
  role: workspaceRole().notNull().default('member'),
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
  /** Whether they also allowed the app to start runs of agents. Passed on to the grant. */
  mayStartRuns: boolean().notNull().default(false),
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
  /** Whether the app may start runs of agents, which the user allows apart from everything else. */
  mayStartRuns: boolean().notNull().default(false),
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
    /** Whether people may change pull requests from Sprout. Null: as the provider suggests. */
    actionsEnabled: boolean(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.provider, table.baseUrl)],
)

export interface ConnectionConfig {
  /** For an installed GitHub App: what it covers. */
  installationId?: string
  /** Only these repositories may be read, even if the app was given more. */
  repositoryIds?: string[]
  /** For a person's own: whether Sprout may act with it, or only see whose it is. Missing on those made before there was a choice. */
  access?: 'act' | 'identify'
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
  /** For a person's own: `act` or `identify`, as in `ConnectionConfig`. */
  access: text(),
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
    /** The name of a built-in icon, an emoji, or a small image as a `data:` URL. */
    icon: text().notNull().default('flag'),
    color: text().notNull().default('#22d3ee'),
    /** The number the team's next issue will get. */
    nextIssueNumber: integer().notNull().default(1),
    /** Whether merging a pull request that says it closes an issue moves that to Done. */
    closeOnMerge: boolean().notNull().default(false),
    /** Whether only the people in it can see it and what is in it. See docs/team-access.md. */
    isPrivate: boolean().notNull().default(false),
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

/** The teams a guest gets who uses an invite. */
export const workspaceInviteTeams = pgTable(
  'workspace_invite_teams',
  {
    inviteId: uuid()
      .notNull()
      .references(() => workspaceInvites.id, { onDelete: 'cascade' }),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.inviteId, table.teamId] })],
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

/**
 * The statuses a workspace's issues can have, in order of `position` within their category. Every category has at
 * least one, and its first is the default. A trigger gives new workspaces theirs (see migration 0032).
 */
export const issueStatuses = pgTable(
  'issue_statuses',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    category: issueStatus().notNull(),
    name: text().notNull(),
    position: integer().notNull(),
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
    /** Since when anyone on the internet can read the project and its issues. Null: only the workspace can. */
    publicSince: timestamp({ withTimezone: true }),
    publishedById: uuid().references(() => users.id, { onDelete: 'set null' }),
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
    /** The category of its status. */
    status: issueStatus().notNull().default('todo'),
    /** Never null: a trigger picks the default of the category if this is left out or belongs to another one. */
    statusId: uuid().references(() => issueStatuses.id),
    priority: issuePriority().notNull().default('none'),
    assigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    projectId: uuid().references(() => projects.id, { onDelete: 'set null' }),
    /**
     * Set on a sub-issue: the issue it is part of, in the same workspace. Never the ID of another sub-issue.
     * Take `lockHierarchy` before changing it.
     */
    parentId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    /** Calendar date with no time or zone, as `YYYY-MM-DD`. */
    deadline: date({ mode: 'string' }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.workspaceId, table.key), index().on(table.teamId), index().on(table.projectId), index().on(table.parentId)],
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
  (table) => [primaryKey({ columns: [table.issueId, table.labelId] }), index().on(table.labelId)],
)

/**
 * Issues of one workspace that have to do with each other. Two issues have at most one relation, which is stored once
 * and shows on both. Take `lockHierarchy` before changing any.
 */
export const issueRelations = pgTable(
  'issue_relations',
  {
    /** The one that blocks the other. If they are only related, either of the two. */
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    otherId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    type: issueRelationType().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.issueId, table.otherId] }),
    uniqueIndex('issue_relations_pair_index').on(sql`least(${table.issueId}, ${table.otherId})`, sql`greatest(${table.issueId}, ${table.otherId})`),
    index().on(table.otherId),
    check('issue_relations_not_itself', sql`${table.issueId} <> ${table.otherId}`),
  ],
)

export interface Attachment {
  /** What its file is stored under. Missing on those from before files were kept. */
  id?: string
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
    /**
     * Set if an agent did it, on behalf of the actor, who started this run. It is never written by a
     * person. A run is only deleted together with its workspace, so the mark lasts as long as the entry.
     */
    agentRunId: uuid().references((): AnyPgColumn => agentRuns.id, { onDelete: 'set null' }),
    /** The runner's id for what the agent asked for, so that it is done once. */
    agentRequestId: uuid(),
    /** Set if merging this pull request did it. The actor is who merged it, if Sprout knows them. */
    pullRequestId: uuid().references((): AnyPgColumn => pullRequests.id, { onDelete: 'set null' }),
    /** Display text for what the event points at: the new status, assignee or label, the key of the parent issue or of a related one, or who is mentioned. */
    target: text(),
    body: text(),
    /** The files themselves are kept elsewhere; see `attachments.ts`. */
    attachments: jsonb().$type<Attachment[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.issueId), index().on(table.pullRequestId), unique().on(table.agentRunId, table.agentRequestId)],
)

/** Files on their way to a comment that has not been sent yet. If it never is, they are removed after a day. */
export const uploads = pgTable('uploads', {
  id: id(),
  /** Not a reference: if the issue is deleted first, the file still has to be removed. */
  issueId: uuid().notNull(),
  name: text().notNull(),
  /** In bytes. */
  size: integer().notNull(),
  createdAt: createdAt(),
})

/** One entry in a person's inbox, pointing at what caused it: an issue's timeline event, a pull request's, or a run that ended. */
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
    issueId: uuid().references(() => issues.id, { onDelete: 'cascade' }),
    eventId: uuid().references(() => issueEvents.id, { onDelete: 'cascade' }),
    pullRequestEventId: uuid().references((): AnyPgColumn => pullRequestEvents.id, { onDelete: 'cascade' }),
    agentRunId: uuid().references((): AnyPgColumn => agentRuns.id, { onDelete: 'cascade' }),
    type: notificationType().notNull(),
    /** Null while unread. */
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index().on(table.userId, table.createdAt),
    index().on(table.eventId),
    index().on(table.agentRunId),
    check(
      'notifications_subject_check',
      sql`case when ${table.pullRequestEventId} is null and ${table.agentRunId} is null
        then ${table.issueId} is not null and ${table.eventId} is not null
        else ${table.issueId} is null and ${table.eventId} is null and num_nonnulls(${table.pullRequestEventId}, ${table.agentRunId}) = 1
      end`,
    ),
  ],
)

/** What someone chose for themselves. Synced to them only. */
export const userPreferences = pgTable('user_preferences', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  theme: jsonb().$type<Theme>(),
  /** The last theme from Open VSX, kept so that going back to it takes no search. */
  importedTheme: jsonb().$type<Theme>(),
})

/** What each person wants to hear about pull requests. Without a row: everything. */
export const notificationSettings = pgTable('notification_settings', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  pullRequestComments: boolean().notNull().default(true),
  pullRequestChecks: boolean().notNull().default(true),
  /** Reviews, merges and everything else. */
  pullRequestActivity: boolean().notNull().default(true),
})

// ---------------------------------------------------------------------------
// Pull requests

/** A repository whose pull requests a workspace shows. An owner chose it. */
export const repositories = pgTable(
  'repositories',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    integrationId: uuid()
      .notNull()
      .references(() => integrations.id, { onDelete: 'cascade' }),
    /** The workspace's connection it is read through. */
    connectionId: uuid()
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    /** The host's own id, which survives renaming. */
    hostId: text().notNull(),
    name: text().notNull(),
    url: text(),
    private: boolean().notNull(),
    defaultBranch: text(),
    /** Encrypted: the secret its events are signed with, for hosts where each repository has its own. */
    secrets: text(),
    lastEventAt: timestamp({ withTimezone: true }),
    /** When its list was last read. Null until the first time has finished. */
    syncedAt: timestamp({ withTimezone: true }),
    /** When to look again without being told. */
    nextSyncAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** What the host called the list when it was last read, to ask whether it has changed. */
    etag: text(),
    error: text(),
    errorAt: timestamp({ withTimezone: true }),
    /** Also the moment from which people are told about changes. */
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.workspaceId, table.integrationId, table.hostId), index().on(table.connectionId)],
)

export const pullState = pgEnum('pull_state', ['draft', 'open', 'merged', 'closed'])

/**
 * The parts of a pull request that lists need. Descriptions, comments and code are fetched from
 * the host when someone opens one, and never stored.
 */
export const pullRequests = pgTable(
  'pull_requests',
  {
    id: id(),
    repositoryId: uuid()
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    /** GitHub's GraphQL id. */
    nodeId: text(),
    title: text().notNull(),
    url: text(),
    state: pullState().notNull(),
    /** The author's account at the host. */
    authorId: text(),
    authorName: text(),
    sourceBranch: text().notNull(),
    targetBranch: text().notNull(),
    headSha: text().notNull(),
    /** Null until its details have been read. */
    additions: integer(),
    deletions: integer(),
    changedFiles: integer(),
    /** Without tests, documentation, configuration and generated files. */
    coreAdditions: integer(),
    coreDeletions: integer(),
    /** `none`, `pending`, `approved` or `changes_requested`. */
    reviewState: text().notNull().default('none'),
    reviewers: jsonb().$type<{ id: string; name: string; state: string }[]>().notNull().default([]),
    /** `none`, `pending`, `passing`, `failing` or `unknown`. */
    checksState: text().notNull().default('none'),
    autoMerge: boolean().notNull().default(false),
    labels: jsonb().$type<string[]>().notNull().default([]),
    openedAt: timestamp({ withTimezone: true }).notNull(),
    hostUpdatedAt: timestamp({ withTimezone: true }).notNull(),
    mergedAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    /** When Sprout first saw the present commit. */
    pushedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When its details were last read. Null while only the list has been. */
    syncedAt: timestamp({ withTimezone: true }),
  },
  (table) => [unique().on(table.repositoryId, table.number), index().on(table.repositoryId, table.headSha)],
)

/** Which issues a pull request is about. */
export const pullRequestIssues = pgTable(
  'pull_request_issues',
  {
    pullRequestId: uuid()
      .notNull()
      .references(() => pullRequests.id, { onDelete: 'cascade' }),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    /** `mentioned`: its key is in the title, branch or description. `manual`: someone linked it. */
    source: text().notNull(),
    /** Someone removed it, so mentioning it again does not bring it back. */
    removed: boolean().notNull().default(false),
    /** Its description says that it closes the issue, and it goes into the default branch. */
    closes: boolean().notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.pullRequestId, table.issueId] }), index().on(table.issueId)],
)

/** Something that happened to a pull request and that someone may be told about. */
export const pullRequestEvents = pgTable(
  'pull_request_events',
  {
    id: id(),
    pullRequestId: uuid()
      .notNull()
      .references(() => pullRequests.id, { onDelete: 'cascade' }),
    /** See `pulls/changes.ts`. */
    type: text().notNull(),
    /** What makes it this event and no other, so that seeing it twice does not count twice. */
    key: text().notNull(),
    /** Who did it, at the host. */
    actorId: text(),
    actorName: text(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.pullRequestId, table.key)],
)

/** Files a person has marked as reviewed. The mark counts only while the file's changes stay the same. */
export const pullRequestReviewed = pgTable(
  'pull_request_reviewed',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pullRequestId: uuid()
      .notNull()
      .references(() => pullRequests.id, { onDelete: 'cascade' }),
    path: text().notNull(),
    patchHash: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.pullRequestId, table.path] })],
)

/** Which of their accounts someone last chose to act with in a repository. */
export const pullRequestAccounts = pgTable(
  'pull_request_accounts',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    repositoryId: uuid()
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    connectionId: uuid()
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.repositoryId] })],
)

/**
 * What people did at a host through Sprout, kept for 90 days. Holds no text they wrote. It names
 * the repository itself, so that disconnecting one does not erase what was done there.
 */
export const pullRequestActions = pgTable(
  'pull_request_actions',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    pullRequestId: uuid().references(() => pullRequests.id, { onDelete: 'set null' }),
    repositoryName: text().notNull(),
    number: integer(),
    action: text().notNull(),
    accountName: text().notNull(),
    headSha: text(),
    /** `started`, `done`, `pending`, `refused`, `failed` or `unknown`. */
    result: text().notNull(),
    /** Chosen by the browser for each press of a button, so that sending it twice acts once. */
    requestId: uuid().notNull(),
    /** What the host calls work it has accepted but not finished. */
    hostRef: text(),
    createdAt: createdAt(),
  },
  (table) => [
    unique().on(table.userId, table.requestId),
    index().on(table.workspaceId, table.createdAt),
    index().on(table.pullRequestId),
  ],
)

/** What to read from a host next. Events and polls only add to this; a worker does the reading. */
export const syncJobs = pgTable(
  'sync_jobs',
  {
    repositoryId: uuid()
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    /** The pull request's number, or 0 for the repository's whole list. */
    number: integer().notNull(),
    runAt: timestamp({ withTimezone: true }).notNull(),
    attempts: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.repositoryId, table.number] }), index().on(table.runAt)],
)

// ---------------------------------------------------------------------------
// Agents. See docs/agents-design.md.

/** What a workspace's owners chose for agents. Without a row: off, and every default below. */
export const agentSettings = pgTable('agent_settings', {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean().notNull().default(false),
  /** The image repositories' own code runs in. Null: the installation's default. */
  toolsImage: text(),
  /** Hosts that code may reach besides the installation's own list. */
  allowedHosts: jsonb().$type<string[]>().notNull().default([]),
  /** What the names of agents' branches start with. May contain `{user}`. */
  branchPrefix: text().notNull().default('sprout'),
  /** Whether a run that has opened a private repository may still publish to a public one. */
  allowPrivateToPublic: boolean().notNull().default(false),
  allowWorkflowChanges: boolean().notNull().default(false),
  /** Whether another agent reviews the drafts of a run once that has finished. */
  reviewDrafts: boolean().notNull().default(false),
})

/**
 * Repositories agents may not use. Names each by its host's own id rather than its row in
 * `repositories`, so that hiding one and showing it again does not quietly let agents in.
 */
export const agentExcludedRepositories = pgTable(
  'agent_excluded_repositories',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    integrationId: uuid()
      .notNull()
      .references(() => integrations.id, { onDelete: 'cascade' }),
    hostId: text().notNull(),
    /** As it was called when it was excluded. */
    name: text().notNull(),
    excludedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.workspaceId, table.integrationId, table.hostId)],
)

/** Someone's sign-in to an agent program. The credential is in a volume only that program reads, never here. */
export const agentAccounts = pgTable(
  'agent_accounts',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Which program: `claude`. */
    provider: text().notNull(),
    /** Names the volume. Random, so that it says nothing about whose it is. */
    volumeId: uuid().notNull().unique().defaultRandom(),
    /** `disconnected`, `connected` or `expired`. */
    status: text().notNull().default('disconnected'),
    /** The kind of account, as the program reports it. */
    kind: text(),
    /** When the sign-in ends, if known. */
    expiresAt: timestamp({ withTimezone: true }),
    /** The runner's id for the latest attempt to sign in, until it has succeeded or been cleared away. */
    signInId: uuid(),
    /**
     * Goes up whenever an attempt starts, ends or is cleared away and when the account is removed,
     * and never back. A page sends the one it showed, so that it cannot change what it did not show.
     */
    revision: integer().notNull().default(0),
    /** Set while a sign-in is being started or removed, so that only one request does that at a time. */
    busyUntil: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.userId, table.provider)],
)

export const agentRunState = pgEnum('agent_run_state', [
  'queued',
  'preparing',
  'working',
  'done',
  'failed',
  'stopped',
  'timed_out',
])

/** What a run may use, fixed when it starts. */
export interface AgentRunLimits {
  totalMinutes?: number
  silentMinutes?: number
  turns?: number
  memoryMb?: number
  cpus?: number
}

/** One piece of work by an agent, on an issue or as a review of a pull request. Outlives the issue and the starter's account, as a record of what was done. */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    issueId: uuid().references(() => issues.id, { onDelete: 'set null' }),
    /** `work` on an issue, or `review` of a pull request: see `agentReviews`. */
    kind: text().notNull().default('work'),
    /** What it is about in short: the issue's key, or `#12` for a review. */
    issueKey: text().notNull(),
    starterId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** The starter's own account at the code host, which pushes are made with. */
    connectionId: uuid().references(() => connections.id, { onDelete: 'set null' }),
    accountId: uuid().references(() => agentAccounts.id, { onDelete: 'set null' }),
    /** The account's `revision` that the starter agreed to. With another one it can be someone else's Claude account. */
    accountRevision: integer(),
    state: agentRunState().notNull().default('queued'),
    /** The runner's stage: `fetch` or `work`. Null while there is none. */
    stage: text(),
    /** The run whose branches this one took over, to go on with one of its pull requests. Null for one that began anew, or once that run is gone. */
    followsId: uuid().references((): AnyPgColumn => agentRuns.id, { onDelete: 'set null' }),
    /** The number of the pull request it goes on with, which is all it may publish to. Null for one that began anew. */
    followsPullNumber: integer(),
    /** The starter was told that another agent reviews its drafts with their accounts. Without that, none does. */
    reviewsDrafts: boolean().notNull().default(false),
    /**
     * Exactly what is sent to the agent, as the starter saw it. For a review it holds the changes themselves, so it
     * is written when the review begins and emptied when it ends.
     */
    input: text().notNull(),
    /**
     * What it may ask to open, as the starter saw it, by the name the agent was told. Whether it still may is
     * asked anew each time. Empty for a run whose one repository is fetched before the work.
     */
    offered: jsonb().$type<{ id: string; name: string; canWrite: boolean; canPublish: boolean }[]>().notNull().default([]),
    /**
     * Everything before the last part of its branches' names, such as `sprout/spr-57-k3f9`. A review has no
     * branches. Its own is made from the pull request, so that only one at a time reviews that.
     */
    branchPrefix: text().notNull(),
    /** When it was first allowed to open a private repository. Never cleared. */
    openedPrivateAt: timestamp({ withTimezone: true }),
    /** When the permission to push ended. Null as long as the run may go on. */
    pushUntil: timestamp({ withTimezone: true }),
    /** Who the agent's commits are from, fixed when the work starts. Null: this run cannot publish. */
    committerEmail: text(),
    /** What the starter has to know about its pushes, such as that one may have come too late. */
    warnings: jsonb().$type<string[]>().notNull().default([]),
    /** The prompt disclosed a non-public repository, even if never opened. Inherited by follow-ups. */
    offeredPrivate: boolean('offered_private').notNull().default(false),
    /** Terminal answers to issue writes, including those without an event. */
    issueAnswers: jsonb().$type<Record<string, { ok: boolean; message: string }>>().notNull().default({}),
    limits: jsonb().$type<AgentRunLimits>().notNull().default({}),
    /** Why it ended, in words for the starter. */
    endReason: text(),
    /** What the starter has to do before another run can work: `sign_in`, or null. */
    needs: text(),
    /** Chosen by the browser for each press of Start, so that sending it twice starts one run. */
    requestId: uuid().notNull(),
    /** Someone stopped it, or it may no longer go on. It ends once the runner has ended its containers. */
    stopRequestedAt: timestamp({ withTimezone: true }),
    /** When an API instance has to look at it next. While one does, a moment after which another may take over. */
    dueAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Whoever is looking at it now. Nobody else may save anything about it. */
    claimId: uuid(),
    /** Since when looking at it has failed. Null while that works. */
    failingSince: timestamp({ withTimezone: true }),
    /** It has ended and its files are kept, but the runner has not confirmed yet that nothing more can start in them. */
    stopPending: boolean().notNull().default(false),
    /** When the runner is to delete what is left of it. Null before it has ended and once that is done. */
    removeAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    startedAt: timestamp({ withTimezone: true }),
    endedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique().on(table.starterId, table.requestId),
    // Only one run at a time owns a set of branches. A later one may take them over.
    uniqueIndex('agent_runs_active_prefix_unique')
      .on(table.workspaceId, table.branchPrefix)
      .where(sql`${table.state} in ('queued', 'preparing', 'working')`),
    index().on(table.workspaceId, table.createdAt),
    index().on(table.issueId),
    index().on(table.state, table.createdAt),
  ],
)

/** What a review by an agent is about, and what came of it. The findings are at the code host, not here. */
export const agentReviews = pgTable('agent_reviews', {
  runId: uuid()
    .primaryKey()
    .references(() => agentRuns.id, { onDelete: 'cascade' }),
  /** The pull request's, in the repository of the run. Sprout may not have read that one yet. */
  number: integer().notNull(),
  /** Asked for by the workspace's setting, after the run that opened the pull request. */
  isAutomatic: boolean().notNull().default(false),
  /** The one commit it is about. Null until the review begins. */
  headSha: text(),
  /** Which lines can have a comment, while the review goes on. */
  places: jsonb().$type<ReviewPlaces[]>(),
  /** `no_issues` or `changes_needed`. Null until the agent has said so. */
  verdict: text(),
  findings: integer(),
  /** `started` right before it is sent to the host, then `done`. Null: nothing was sent. */
  posting: text(),
  /** The host's id for the review. It is what marks it as an agent's, because its text can be copied by anyone. */
  hostReviewId: text(),
})

/** Lines of a file that are part of the changes, from and to, for each version of it. */
export interface ReviewPlaces {
  path: string
  old: [number, number][]
  new: [number, number][]
}

/** What a connected app wants to start, as its user was last shown it. See `agents/app-starts.ts`. */
export const agentRunPreviews = pgTable(
  'agent_run_previews',
  {
    /** Also the `requestId` of the run that comes of it, so that there is never more than one. */
    id: id(),
    grantId: uuid()
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    wanted: jsonb().$type<WantedRun>().notNull(),
    /** A hash of everything that starting it agrees to. With another one by now, it has to be looked at again. */
    fingerprint: text().notNull(),
    /** Goes to the app with the question to its user, and comes back with the answer. The assistant never sees it. */
    confirmation: uuid().notNull().defaultRandom(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.grantId), index().on(table.expiresAt)],
)

/** What someone asks for through a connected app. */
export type WantedRun =
  | { kind: 'work'; issueKey: string; note: string }
  | { kind: 'review'; pullRequestId: string }
  /** `include`: parts by people outside the repository to send, too. `leaveOut`: other parts not to send. */
  | { kind: 'follow_up'; pullRequestId: string; note: string; include: string[]; leaveOut: string[] }

/**
 * Runs the runner may know of, from before it first hears of one until it has confirmed its removal. This
 * refers to no other table on purpose: a run can be deleted, such as with its workspace, and still has to
 * be stopped and removed there.
 */
export const agentRunsAtRunner = pgTable(
  'agent_runs_at_runner',
  {
    runId: uuid().primaryKey(),
    /** When to try to remove it next, once the run itself is gone. */
    dueAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index().on(table.dueAt)],
)

/** A repository a run opened, as it was at that moment. Written before the run is given access. */
export const agentRunRepositories = pgTable(
  'agent_run_repositories',
  {
    id: id(),
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    /** Null once the workspace no longer shows it; the next three still say which it was. */
    repositoryId: uuid().references(() => repositories.id, { onDelete: 'set null' }),
    integrationId: uuid().references(() => integrations.id, { onDelete: 'set null' }),
    hostId: text().notNull(),
    name: text().notNull(),
    /** What the starter could do there: `read` or `write`. */
    access: text().notNull(),
    /** Publication ceiling confirmed at start. Older single-repository runs retain their existing checks. */
    canPublish: boolean().notNull().default(true),
    /** `public`, `private`, `internal` or `unknown`. All but the first count as private. */
    visibility: text().notNull(),
    baseBranch: text().notNull(),
    /** The commit it started from. Null until it is about to be fetched, and again if fetching failed. A run that goes on with another's has that one's. */
    baseSha: text(),
    /** While the agent waits for it: `asked`, and `fetching` once the runner has begun. Null for the one fetched before the work. */
    opening: text(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.runId, table.integrationId, table.hostId), index().on(table.repositoryId)],
)

/** A branch a run created. A run can have several in each repository, one on top of another. */
export const agentRunBranches = pgTable(
  'agent_run_branches',
  {
    id: id(),
    /** Also says which run. */
    runRepositoryId: uuid()
      .notNull()
      .references(() => agentRunRepositories.id, { onDelete: 'cascade' }),
    /** The full name, prefix included. */
    name: text().notNull(),
    /** The branch below it, in the same repository. Null: it is based on the starting branch. */
    parentId: uuid().references((): AnyPgColumn => agentRunBranches.id, { onDelete: 'cascade' }),
    /** Where Sprout last knew it: as pushed, or as a person confirmed it. The branch is the run's only while this is its tip. */
    pushedSha: text(),
    /** Someone else has changed it, so it may be added to but never rewritten. */
    changedByOthers: boolean().notNull().default(false),
    /** An earlier run made it. This one may add to it and never rewrite it, and leaves the text of its pull request alone. */
    takenOver: boolean().notNull().default(false),
    /** For one that was taken over: the commit it was at when it was fetched. */
    startSha: text(),
    pullRequestId: uuid().references(() => pullRequests.id, { onDelete: 'set null' }),
    /** Known as soon as the host has opened it, before Sprout has read it. */
    pullRequestNumber: integer(),
    /** Saved before a draft is asked for, and part of its description, so that it can be found if its number is lost. */
    pullAttempt: text(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.runRepositoryId, table.name), index().on(table.pullRequestId)],
)

/**
 * Every push and refusal, one row for each branch asked for. Names the repository and branch
 * itself, because what was refused may be neither opened nor created by the run.
 */
export const agentRunPushes = pgTable(
  'agent_run_pushes',
  {
    id: id(),
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    branchId: uuid().references(() => agentRunBranches.id, { onDelete: 'set null' }),
    repositoryName: text().notNull(),
    branchName: text().notNull(),
    /** The runner's id for the request. Branches asked for together share it, and move together or not at all. */
    publishRequestId: text().notNull(),
    /** Null when the branch did not exist. */
    beforeSha: text(),
    afterSha: text(),
    rewritten: boolean().notNull().default(false),
    /** The branch it goes on top of. Null: the starting branch. */
    below: text(),
    /**
     * `started`, `done`, `refused`, `failed` or `unknown`. While a run has one that is `started` or
     * `unknown`, it can publish nothing else. Only a person can settle an `unknown` one.
     */
    result: text().notNull(),
    /** Why it was refused or failed. */
    reason: text(),
    /** Who said whether the branch is the run's, when nobody knew. */
    settledById: uuid().references(() => users.id, { onDelete: 'set null' }),
    settledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.runId, table.createdAt), index().on(table.branchId)],
)

/** A run's log, in short entries. May quote private code, so reading it needs access to every repository the run opened. */
export const agentRunEvents = pgTable(
  'agent_run_events',
  {
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    /** Counts up from 1 within the run. The runner's cursor. */
    sequence: integer().notNull(),
    /** `message`, `command` or `files`. */
    kind: text().notNull(),
    /** What the agent said. For the others JSON: see `textOf` in `agents/log.ts`. */
    text: text().notNull(),
    createdAt: createdAt(),
  },
  // By time, to delete old entries.
  (table) => [primaryKey({ columns: [table.runId, table.sequence] }), index().on(table.createdAt)],
)

// ---------------------------------------------------------------------------
// Guides to pull requests, written by a model. See docs/guides.md.

/** The model a workspace's owners have connected. Without a row there is none, and nothing is sent anywhere. */
export const aiConnections = pgTable('ai_connections', {
  /** The key is bound to it, so it stays the same when the connection is changed. */
  id: id(),
  workspaceId: uuid()
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** `anthropic`, or `openai` for any endpoint that works like OpenAI's. */
  provider: text().notNull(),
  baseUrl: text().notNull(),
  model: text().notNull(),
  /** Encrypted: the API key. Null for an endpoint that needs none. */
  secrets: text(),
  /** Allows private addresses and plain http. Only someone who is also an administrator can turn it on. */
  allowPrivateNetwork: boolean().notNull().default(false),
  /** Whether code of private repositories may be sent to it. */
  allowPrivateCode: boolean().notNull().default(false),
  /** How many guides may be asked for in 24 hours. */
  dailyLimit: integer().notNull().default(50),
  createdAt: createdAt(),
})

/** What a guide says. Written by a model that read hostile text, so it is only ever shown as text. */
export interface GuideContent {
  summary: string
  /** In the order to read them. `files` are paths that the pull request changes. */
  steps: { title: string; body: string; files: string[] }[]
  /** Files the model did not see in full. */
  notSeen: string[]
  /** Files no step names. */
  notMentioned: string[]
  /** The host has more files than it named. */
  truncated: boolean
}

/** The one guide of a pull request, and how the latest attempt to write one went. */
export const pullRequestGuides = pgTable(
  'pull_request_guides',
  {
    pullRequestId: uuid()
      .primaryKey()
      .references(() => pullRequests.id, { onDelete: 'cascade' }),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Null until one has been written. This and the next four belong together. */
    content: jsonb().$type<GuideContent>(),
    headSha: text(),
    /** Of the changes it is about. As long as they are the same, it is up to date, whatever the commit. */
    changesHash: text(),
    model: text(),
    writtenAt: timestamp({ withTimezone: true }),
    /** Set while one is being written. Only that attempt may save. */
    attemptId: uuid(),
    attemptedAt: timestamp({ withTimezone: true }).notNull(),
    /** The changes the latest attempt was about. */
    attemptHash: text().notNull(),
    /** Why it failed, in words for whoever reads the page. */
    failure: text(),
  },
  (table) => [index().on(table.workspaceId)],
)

/** One row for each time a model was asked for a guide, to keep to the limit. Outlives the connection, so that connecting again does not start a new count. */
export const aiRequests = pgTable(
  'ai_requests',
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Whoever opened the page or pressed the button. */
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.workspaceId, table.createdAt)],
)

// ---------------------------------------------------------------------------
// What changed, for the copies of a workspace that web apps keep. Triggers write both tables: see docs/sync.md.

export const syncHeads = pgTable('sync_heads', {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** Raised once by every transaction that changes something synced, right before it commits. */
  version: bigint({ mode: 'number' }).notNull().default(0),
  /** The highest version of a deleted item that is no longer in `syncChanges`. */
  prunedTo: bigint({ mode: 'number' }).notNull().default(0),
  /** Another one after a backup was restored, because versions then start again from an earlier one. */
  epoch: uuid().notNull().defaultRandom(),
})

/** One row for each item that ever changed, which says when it last did and holds nothing of it. */
export const syncChanges = pgTable(
  'sync_changes',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The kind of item, such as `issue`. See `sync/entities.ts`. */
    entity: text().notNull(),
    entityId: uuid().notNull(),
    /** Set if only this person may hear of it. Not a reference: checking that would lock their account after `syncHeads`. */
    userId: uuid(),
    version: bigint({ mode: 'number' }).notNull(),
    deleted: boolean().notNull(),
    changedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.entity, table.entityId] }), index().on(table.workspaceId, table.version)],
)
