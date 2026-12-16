import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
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
  passwordHash: text().notNull(),
  createdAt: createdAt(),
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
  createdAt: createdAt(),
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
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.workspaceId, table.name)],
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
