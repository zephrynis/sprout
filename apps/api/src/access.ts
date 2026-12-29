/**
 * Who may see which team, and with it everything in the team. This is the only place that says so for the API,
 * and `sync/entities.ts` applies it to the copies in browsers. See docs/team-access.md.
 *
 * All of it are conditions for a query, so that they hold at the moment something is read or changed.
 */
import { type SQL, type SQLWrapper, and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { Auth } from './auth.ts'
import type { Transaction } from './connections/lock.ts'
import type { Database } from './db/client.ts'
import { issues, projects, teamMembers, teams, workspaceMembers } from './db/schema.ts'

export interface Person {
  userId: string
  workspaceId: string
}
export const personOf = ({ user, workspace }: Pick<Auth, 'user' | 'workspace'>): Person => ({ userId: user.id, workspaceId: workspace.id })

/** `public`: anyone on the internet, for what is shared with them. */
export type Reader = Person | 'public'

/** The rule. `person` and `team` name the rows of `workspace_members` and `teams` that it is about. */
const sees = (person: string, team: string) =>
  sql.raw(
    `(exists (select 1 from team_members joined where joined.team_id = ${team}.id and joined.user_id = ${person}.user_id) or (not ${team}.is_private and ${person}.role <> 'guest'))`,
  )

/** The ids or keys of all teams they see. */
const teamsOf = (who: Reader, column: 'id' | 'key') =>
  who === 'public'
    ? sql`(select seen.${sql.raw(column)} from teams seen where not seen.is_private)`
    : sql`(select seen.${sql.raw(column)} from teams seen join workspace_members person on person.workspace_id = seen.workspace_id where seen.workspace_id = ${who.workspaceId} and person.user_id = ${who.userId} and ${sees('person', 'seen')})`

/** Whether they see the team with this id. */
export const seesTeam = (who: Reader, teamId: SQLWrapper): SQL => sql`${teamId} in ${teamsOf(who, 'id')}`

/** Whether they see the team of the issue with this key, which can be gone by now. */
export const seesKey = (who: Person, key: SQLWrapper): SQL => sql`split_part(${key}, '-', 1) in ${teamsOf(who, 'key')}`

/** False too for someone who has left the workspace. */
export const isNotGuest = ({ userId, workspaceId }: Person): SQL =>
  sql`exists (select 1 from workspace_members person where person.workspace_id = ${workspaceId} and person.user_id = ${userId} and person.role <> 'guest')`

/** Whether they see a project: through one of its teams, or because it has none. */
export const seesProject = (who: Reader, projectId: SQLWrapper = projects.id): SQL =>
  sql`(exists (select 1 from project_teams linked where linked.project_id = ${projectId} and linked.team_id in ${teamsOf(who, 'id')}) or (not exists (select 1 from project_teams linked where linked.project_id = ${projectId}) and ${who === 'public' ? sql`true` : isNotGuest(who)}))`

/** Whether they see a run, by its `issueKey`. One that reviews a pull request has `#12` there, and is about no team. */
export const seesRun = (who: Person, issueKey: SQLWrapper): SQL => sql`(${isNotGuest(who)} and (starts_with(${issueKey}, '#') or ${seesKey(who, issueKey)}))`

/** Those of these people who see a team, which can be named by one of its issues. */
export async function whoSees(database: Pick<Database, 'select'>, team: { id: string } | { issueId: string }, userIds: string[]) {
  if (userIds.length === 0) return new Set<string>()
  const rows = await database
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(teams, eq(teams.workspaceId, workspaceMembers.workspaceId))
    .where(and(isTeam(team), inArray(workspaceMembers.userId, userIds), seesJoinedTeam))
  return new Set(rows.map(({ userId }) => userId))
}

export const isTeam = (team: { id: string } | { issueId: string }) =>
  'id' in team ? eq(teams.id, team.id) : eq(teams.id, sql`(select ${issues.teamId} from ${issues} where ${eq(issues.id, team.issueId)})`)

/** For a query that joins `workspace_members` with `teams`. */
export const seesJoinedTeam = sees('workspace_members', 'teams')

// ---------------------------------------------------------------------------
// Who is in a private team

/** Nobody can join or leave the team, and it stays private or not, until the transaction ends. */
export async function lockTeam(tx: Transaction, teamId: string) {
  const [team] = await tx.select({ isPrivate: teams.isPrivate }).from(teams).where(eq(teams.id, teamId)).for('no key update')
  return team
}

/** Whether someone could still manage the team without this person. */
export async function hasOtherManagers(tx: Transaction, teamId: string, userId: string) {
  const [other] = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, teams.workspaceId), eq(workspaceMembers.userId, teamMembers.userId)))
    .where(and(eq(teamMembers.teamId, teamId), sql`${teamMembers.userId} <> ${userId}`, sql`${workspaceMembers.role} <> 'guest'`))
    .limit(1)
  return other !== undefined
}

/**
 * Takes someone's place in the private teams that nobody else could manage, before they leave the workspace or
 * become a guest. Otherwise nobody could ever see these again.
 *
 * Locks all of their teams, because one that is not private can be about to become it. Locking the person as well
 * keeps them from getting another team until this is done, so the teams are read once more after that.
 */
export async function takeOverTeams(tx: Transaction, { userId, workspaceId }: Person, successorId: string) {
  const lockOwn = () =>
    tx
      .select({ id: teams.id, isPrivate: teams.isPrivate })
      .from(teams)
      .where(
        and(
          eq(teams.workspaceId, workspaceId),
          sql`exists (select 1 from ${teamMembers} where ${teamMembers.teamId} = ${teams.id} and ${teamMembers.userId} = ${userId})`,
        ),
      )
      .orderBy(teams.id)
      .for('no key update')
  await lockOwn()
  await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .for('no key update')
  for (const { id, isPrivate } of await lockOwn()) {
    if (isPrivate && !(await hasOtherManagers(tx, id, userId))) await tx.insert(teamMembers).values({ teamId: id, userId: successorId }).onConflictDoNothing()
  }
}

// ---------------------------------------------------------------------------
// Projects on the internet

/**
 * Ends the sharing of those of these projects whose teams are all private by now. Otherwise they would be back on the
 * internet as soon as they get a team that is not, without anyone having asked for that. Call it after the change.
 *
 * Whoever changes the teams of a project, or whether one is private, locks teams before projects. The projects are
 * locked before this looks at their teams, so that two changes at once do not both miss the other.
 */
export async function stopSharingHidden(tx: Transaction, which: SQL) {
  const locked = await tx.select({ id: projects.id }).from(projects).where(which).orderBy(projects.id).for('no key update')
  if (locked.length === 0) return
  const ids = locked.map(({ id }) => id)
  await tx
    .update(projects)
    .set({ publicSince: null, publishedById: null })
    .where(and(inArray(projects.id, ids), isNotNull(projects.publicSince), sql`not ${seesProject('public')}`))
}
