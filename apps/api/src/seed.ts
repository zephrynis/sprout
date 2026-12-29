/**
 * Fills an empty database with a demo workspace for local development.
 * Run with `pnpm db:seed` (in Docker: `docker compose exec api pnpm db:seed`).
 * Does nothing if the demo workspace already exists.
 */
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { hashPassword } from './auth.ts'
import { db, pool } from './db/client.ts'
import {
  documents,
  issueEvents,
  issueLabels,
  issues,
  labels,
  projects,
  teamMembers,
  teams,
  users,
  workspaceMembers,
  workspaces,
} from './db/schema.ts'

const DEMO_SLUG = 'sprout-demo'
/** Every demo account signs in with this password. For local development only. */
const DEMO_PASSWORD = 'sprout-demo'

await migrate(db, { migrationsFolder: (await import('node:url')).fileURLToPath(new URL('../drizzle', import.meta.url)) })

const [existing] = await db
  .select({ id: workspaces.id })
  .from(workspaces)
  .where(eq(workspaces.slug, DEMO_SLUG))

if (existing) {
  console.log('Demo workspace already exists; nothing to do.')
} else {
  await db.transaction(async (tx) => {
    const passwordHash = await hashPassword(DEMO_PASSWORD)
    const makeAdmin = (await tx.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)).limit(1)).length === 0
    const people = await tx
      .insert(users)
      .values(
        [
          ['Alex Rivera', 'alex@example.com'],
          ['Priya Nair', 'priya@example.com'],
          ['Jonas Weber', 'jonas@example.com'],
          ['Mei Tanaka', 'mei@example.com'],
        // The first demo account administers the instance, unless a real account already does.
        ].map(([name, email], index) => ({ name, username: name.toLowerCase().replace(' ', '.'), email, passwordHash, isAdmin: index === 0 && makeAdmin })),
      )
      .returning({ id: users.id, name: users.name })
    const userId = (name: string) => people.find((person) => person.name === name)!.id

    const [workspace] = await tx
      .insert(workspaces)
      .values({ name: 'Sprout', slug: DEMO_SLUG })
      .returning({ id: workspaces.id })
    await tx
      .insert(workspaceMembers)
      .values(
        people.map((person) => ({
          workspaceId: workspace.id,
          userId: person.id,
          // Alex is the account the demo signs in with.
          role: person.name === 'Alex Rivera' ? ('owner' as const) : ('member' as const),
        })),
      )

    const teamRows = await tx
      .insert(teams)
      .values(
        (
          [
            ['Engineering', 'ENG', 'terminal', '#60a5fa', 151],
            ['Design', 'DES', 'palette', '#f472b6', 62],
            ['Marketing', 'MKT', 'flame', '#fb923c', 1],
            ['Support', 'SUP', 'lifebuoy', '#34d399', 1],
            ['Sales', 'SAL', 'coin', '#facc15', 1],
            ['Operations', 'OPS', 'settings', '#a78bfa', 1],
          ] as const
        ).map(([name, key, icon, color, nextIssueNumber]) => ({
          workspaceId: workspace.id,
          name,
          key,
          icon,
          color,
          nextIssueNumber,
        })),
      )
      .returning({ id: teams.id, key: teams.key })
    const teamId = (key: string) => teamRows.find((team) => team.key === key)!.id

    // Everyone starts in the first three teams; the rest are there to be joined.
    await tx.insert(teamMembers).values(
      ['ENG', 'DES', 'MKT'].flatMap((key) =>
        people.map((person) => ({ teamId: teamId(key), userId: person.id })),
      ),
    )

    const labelRows = await tx
      .insert(labels)
      .values(
        ['Bug', 'Feature', 'Improvement', 'Design', 'Auth', 'Docs'].map((name) => ({
          workspaceId: workspace.id,
          name,
        })),
      )
      .returning({ id: labels.id, name: labels.name })
    const labelId = (name: string) => labelRows.find((label) => label.name === name)!.id

    const projectRows = await tx
      .insert(projects)
      .values(
        ['Auth hardening', 'Public API', 'Onboarding refresh'].map((name) => ({
          workspaceId: workspace.id,
          name,
        })),
      )
      .returning({ id: projects.id, name: projects.name })
    const projectId = (name: string) => projectRows.find((project) => project.name === name)!.id

    await tx.insert(documents).values([
      {
        workspaceId: workspace.id,
        teamId: teamId('ENG'),
        title: 'How we review pull requests',
        content:
          '# Before you ask for a review\n\n- [ ] The checks pass\n- [ ] The description says **why**, not only what\n- [ ] It is small enough to read in one sitting\n\n# As a reviewer\n\nAnswer within a day. If you cannot, say so, and someone else takes over.',
        createdById: userId('Priya Nair'),
        updatedById: userId('Jonas Weber'),
      },
      {
        workspaceId: workspace.id,
        teamId: teamId('ENG'),
        title: 'Rotating the signing keys',
        content: '1. Create the new key\n2. Deploy with both keys\n3. Wait a day, then remove the old one',
        createdById: userId('Alex Rivera'),
        updatedById: userId('Alex Rivera'),
      },
    ])

    type Status = (typeof issues.$inferInsert)['status']
    type Priority = (typeof issues.$inferInsert)['priority']
    type Seed = [
      key: string,
      title: string,
      status: Status,
      priority: Priority,
      assignee: string | null,
      labelNames: string[],
      extra?: { description?: string; project?: string; deadline?: string },
    ]

    const seeds: Seed[] = [
      [
        'ENG-142',
        'Session expires while a form is still open',
        'todo',
        'high',
        'Alex Rivera',
        ['Bug', 'Auth'],
        {
          description:
            'Long forms lose their contents when the session times out mid-edit. We should either refresh the session while the user is typing or keep a local draft and restore it after signing back in.',
          project: 'Auth hardening',
          deadline: '2026-12-20',
        },
      ],
      ['ENG-150', 'Autosave for the issue editor', 'todo', 'medium', null, ['Feature']],
      ['ENG-138', 'Rate limit the public API', 'in_progress', 'urgent', 'Jonas Weber', ['Feature'], { project: 'Public API' }],
      ['ENG-131', 'Expose session expiry time to the client', 'in_progress', 'high', 'Priya Nair', ['Auth'], { project: 'Auth hardening' }],
      ['ENG-127', 'Paginate the issues endpoint', 'backlog', 'low', null, ['Improvement'], { project: 'Public API' }],
      ['ENG-120', 'Move background jobs off cron', 'done', 'medium', 'Alex Rivera', ['Improvement']],
      ['ENG-97', 'Sign-in redirect loses the original URL', 'done', 'high', 'Alex Rivera', ['Bug', 'Auth']],
      ['ENG-88', 'Write the API changelog', 'backlog', 'none', null, ['Docs']],
      ['DES-61', 'Session timeout warning banner', 'backlog', 'medium', null, ['Design']],
      ['DES-57', 'Empty states for lists', 'in_progress', 'medium', 'Mei Tanaka', ['Design']],
      ['DES-52', 'Illustration style for empty states', 'done', 'low', 'Mei Tanaka', ['Design']],
      ['DES-49', 'Onboarding checklist layout', 'todo', 'high', 'Mei Tanaka', ['Design'], { project: 'Onboarding refresh', deadline: '2027-01-15' }],
    ]

    for (const [key, title, status, priority, assignee, labelNames, extra] of seeds) {
      const [issue] = await tx
        .insert(issues)
        .values({
          workspaceId: workspace.id,
          teamId: teamId(key.split('-')[0]),
          key,
          title,
          description: extra?.description ?? '',
          status,
          priority,
          assigneeId: assignee ? userId(assignee) : null,
          projectId: extra?.project ? projectId(extra.project) : null,
          deadline: extra?.deadline ?? null,
          createdById: userId('Priya Nair'),
        })
        .returning({ id: issues.id })
      await tx
        .insert(issueLabels)
        .values(labelNames.map((name) => ({ issueId: issue.id, labelId: labelId(name) })))
      await tx
        .insert(issueEvents)
        .values({ issueId: issue.id, type: 'created', actorId: userId('Priya Nair') })
    }
  })

  console.log(`Seeded the demo workspace. Sign in as alex@example.com with password "${DEMO_PASSWORD}".`)
}

await pool.end()
