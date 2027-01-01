import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, describe, test } from 'node:test'
import { and, eq, sql } from 'drizzle-orm'
import { type Client, closeDatabase, createClient, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const {
  agentReviews, agentRunBranches, agentRunPushes, agentRunRepositories, agentRuns, connections, integrations, issueEvents, issueLabels, issueRelations, issues, labels, notifications,
  projects, pullRequestActions, pullRequestIssues, pullRequests, repositories, syncChanges, syncHeads, teamMembers, users, workspaceMembers, workspaces,
} = await import('../db/schema.ts')
const { updateSettings } = await import('../settings.ts')
const { showBatch } = await import('../sync/changes.ts')
const { prune } = await import('../sync/prune.ts')

after(closeDatabase)

interface Point {
  epoch: string
  version: number
}

/** A workspace with an owner, a member, a team and an issue of the owner's that is assigned to the member. */
async function setUp() {
  const { client: owner, session } = await signUpOwner('Olga')
  const { client: member, session: memberSession } = await signUpInvited(owner, 'Max')
  const team = await createTeam(owner)
  const issue = (await owner.post('/issues', { teamId: team.id, title: 'First', assigneeId: memberSession.user.id })).body
  const workspaceId = session.workspace.id as string
  const [ownerId, memberId] = [session.user.id as string, memberSession.user.id as string]
  return { owner, member, team, issue, workspaceId, ownerId, memberId, asOwner: `${ownerId}.${workspaceId}`, asMember: `${memberId}.${workspaceId}` }
}
type Setup = Awaited<ReturnType<typeof setUp>>

const as = (viewer: string) => ({ 'X-Sprout-Viewer': viewer })
const bootstrap = (client: Client, viewer: string) => client.request('GET', '/sync/bootstrap', undefined, as(viewer))
const changes = (client: Client, viewer: string, { epoch, version }: Point, schema = 4) =>
  client.request('GET', `/sync/changes?since=${version}&epoch=${epoch}&schema=${schema}`, undefined, as(viewer))

/** What an open page is told after something was done, as `issue <id>` or `-issue <id>`. */
async function toldAfter({ owner, asOwner }: Pick<Setup, 'owner' | 'asOwner'>, act: () => Promise<unknown>) {
  const before = (await bootstrap(owner, asOwner)).body
  await act()
  const { body } = await changes(owner, asOwner, before)
  assert.equal(body.reset, undefined)
  return [
    ...Object.entries<any[]>(body.rows).flatMap(([entity, rows]) => rows.map(({ id }) => `${entity} ${id}`)),
    ...Object.entries<string[]>(body.deleted).flatMap(([entity, ids]) => ids.map((id) => `-${entity} ${id}`)),
    ...(body.touched.run ?? []).map((id: string) => `run ${id}`),
  ].sort()
}

/** A pull request and a run of an agent that has ended, with everything around them. */
async function addPullAndRun({ workspaceId, ownerId, issue }: Setup) {
  const [integration] = await db.insert(integrations).values({ provider: 'forgejo', name: 'Forge', baseUrl: `https://${randomUUID()}.test` }).returning()
  const [connection] = await db.insert(connections).values({ integrationId: integration.id, ownerType: 'workspace', workspaceId, method: 'token', name: 'c' }).returning()
  const [repository] = await db
    .insert(repositories)
    .values({ workspaceId, integrationId: integration.id, connectionId: connection.id, hostId: '1', name: 'acme/web', private: true, error: 'The token of olga@example.com is refused.' })
    .returning()
  const at = new Date()
  const [pull] = await db
    .insert(pullRequests)
    .values({ repositoryId: repository.id, number: 7, title: 'Pull', state: 'open', sourceBranch: 'a', targetBranch: 'main', headSha: 'abc', openedAt: at, hostUpdatedAt: at })
    .returning()
  const [run] = await db
    .insert(agentRuns)
    .values({ workspaceId, issueId: issue.id, issueKey: issue.key, starterId: ownerId, state: 'done', input: '', branchPrefix: randomUUID(), requestId: randomUUID(), endedAt: at })
    .returning()
  const [opened] = await db
    .insert(agentRunRepositories)
    .values({ runId: run.id, repositoryId: repository.id, integrationId: integration.id, hostId: '1', name: 'acme/web', access: 'write', visibility: 'private', baseBranch: 'main' })
    .returning()
  const [branch] = await db.insert(agentRunBranches).values({ runRepositoryId: opened.id, name: 'b' }).returning()
  const [notice] = await db.insert(notifications).values({ workspaceId, userId: ownerId, agentRunId: run.id, type: 'agent' }).returning()
  return { integration, repository, pull, run, opened, branch, notice }
}

describe('what counts as a change', () => {
  test('each of an issue, its labels, and what they are called', async () => {
    const setup = await setUp()
    const { owner, issue, workspaceId } = setup
    const [label] = await db.insert(labels).values({ workspaceId, name: 'Odd' }).returning()
    assert.deepEqual(await toldAfter(setup, () => db.insert(issueLabels).values({ issueId: issue.id, labelId: label.id })), [`issue ${issue.id}`])
    assert.deepEqual(await toldAfter(setup, () => db.delete(labels).where(eq(labels.id, label.id))), [`-label ${label.id}`, `issue ${issue.id}`])
    assert.deepEqual(await toldAfter(setup, () => owner.patch('/issues/ENG-1', { description: 'Read it anew' })), [`issue ${issue.id}`])
  })

  test('a relation, on both issues, and on the one that is left', async () => {
    const setup = await setUp()
    const { owner, issue, team, asOwner } = setup
    const other = (await owner.post('/issues', { teamId: team.id, title: 'Second' })).body
    const both = [`issue ${issue.id}`, `issue ${other.id}`].sort()
    const stored = { issueId: issue.id, otherId: other.id }
    assert.deepEqual(await toldAfter(setup, () => db.insert(issueRelations).values({ ...stored, type: 'related' })), both)
    assert.deepEqual(await toldAfter(setup, () => db.update(issueRelations).set({ type: 'blocks' }).where(eq(issueRelations.issueId, issue.id))), both)
    const { rows } = (await bootstrap(owner, asOwner)).body
    const ids = (id: string) => rows.issue.filter((row: any) => row.id === id).map(({ blockedByIds, blockingIds, relatedIds }: any) => [blockedByIds, blockingIds, relatedIds])
    assert.deepEqual([ids(issue.id), ids(other.id)], [[[[], [other.id], []]], [[[issue.id], [], []]]])
    assert.deepEqual(await toldAfter(setup, () => db.delete(issueRelations).where(eq(issueRelations.issueId, issue.id))), both)
    await db.insert(issueRelations).values({ ...stored, type: 'related' })
    assert.deepEqual(await toldAfter(setup, () => db.delete(issues).where(eq(issues.id, other.id))), [`-issue ${other.id}`, `issue ${issue.id}`])
  })

  test('the name of a status, but not on its issues, and its category on both', async () => {
    const setup = await setUp()
    const { owner, issue, asOwner } = setup
    const added = (await owner.post('/statuses', { name: 'Later', category: 'todo' })).body
    await owner.patch('/issues/ENG-1', { statusId: added.id })
    assert.deepEqual(await toldAfter(setup, () => owner.patch(`/statuses/${added.id}`, { name: 'Someday' })), [`status ${added.id}`])
    const told = await toldAfter(setup, () => owner.patch(`/statuses/${added.id}`, { category: 'backlog' }))
    assert.ok(told.includes(`issue ${issue.id}`) && told.includes(`status ${added.id}`))
    const { rows } = (await bootstrap(owner, asOwner)).body
    assert.deepEqual([rows.issue[0].statusId, rows.issue[0].status], [added.id, 'backlog'])
    assert.deepEqual(rows.status.find(({ id }: any) => id === added.id), { id: added.id, name: 'Someday', category: 'backlog', position: 1 })
  })

  test('joining a team, which only the one who joined sees', async () => {
    const setup = await setUp()
    const { owner, member, team, asOwner, asMember, memberId } = setup
    const before = (await bootstrap(member, asMember)).body
    assert.equal(before.rows.team[0].joined, false)
    assert.equal((await member.post(`/teams/${team.id}/join`)).status, 200)
    const [joinedTeam] = (await changes(member, asMember, before)).body.rows.team
    assert.deepEqual([joinedTeam.joined, joinedTeam.memberIds], [true, [memberId, setup.ownerId].sort()])
    const other = await createTeam(owner, 'Design', 'DSN')
    const own = (await bootstrap(member, asMember)).body.rows.team
    assert.deepEqual(own.map(({ key, joined }: any) => [key, joined]).sort(), [['DSN', false], ['ENG', true]])
    assert.deepEqual(await toldAfter({ owner, asOwner }, () => db.insert(teamMembers).values({ teamId: other.id, userId: memberId })), [`team ${other.id}`])
  })

  test('someone’s new name, wherever it shows, and nothing for a new password', async () => {
    const setup = await setUp()
    const { owner, memberId, ownerId, issue } = setup
    const project = (await owner.post('/projects', { name: 'Led', leadId: memberId })).body
    await setup.member.post('/issues/ENG-1/comments', { body: 'x'.repeat(400) })
    const [notice] = await db.select().from(notifications).where(eq(notifications.userId, ownerId))
    const rename = () => db.update(users).set({ name: 'Maxi' }).where(eq(users.id, memberId))
    assert.deepEqual(await toldAfter(setup, rename), [`member ${memberId}`, `notification ${notice.id}`, `project ${project.id}`])
    assert.deepEqual(await toldAfter(setup, () => db.update(users).set({ passwordHash: 'new' }).where(eq(users.id, memberId))), [])

    const { rows } = (await bootstrap(owner, setup.asOwner)).body
    assert.deepEqual(rows.notification[0], {
      ...{ id: notice.id, type: 'comment', read: false, createdAt: notice.createdAt.toISOString(), issueId: issue.id, eventId: notice.eventId, actor: { id: memberId, name: 'Maxi' } },
      ...{ agentRunId: null, isReply: false, target: null, excerpt: 'x'.repeat(300) },
    })
    // Their account is gone, and what they did stays.
    const told = await toldAfter(setup, () => db.delete(users).where(eq(users.id, memberId)))
    assert.deepEqual(told, [`-member ${memberId}`, `issue ${issue.id}`, `notification ${notice.id}`, `project ${project.id}`])
  })

  test('the theme someone chose, for nobody else', async () => {
    const setup = await setUp()
    const { owner, member, asOwner, asMember, memberId } = setup
    const theme = { id: 'nord', name: 'Nord', type: 'dark', colors: { 'editor.background': '#2e3440' }, tokenColors: [{ scope: ['comment'], settings: { foreground: '#616e88' } }] }
    const before = (await bootstrap(member, asMember)).body
    assert.deepEqual(before.rows.preferences, [])
    assert.deepEqual(await toldAfter(setup, () => member.patch('/account/preferences', { theme, importedTheme: theme })), [])
    const row = { id: memberId, theme, importedTheme: theme }
    assert.deepEqual((await changes(member, asMember, before)).body.rows, { preferences: [row] })
    assert.deepEqual((await bootstrap(member, asMember)).body.rows.preferences, [row])
    assert.deepEqual((await bootstrap(owner, asOwner)).body.rows.preferences, [])

    const elsewhere = await setUp()
    await db.insert(workspaceMembers).values({ workspaceId: elsewhere.workspaceId, userId: memberId, role: 'member' })
    assert.deepEqual(await toldAfter(elsewhere, () => member.patch('/account/preferences', { theme: { ...theme, id: 'other' } })), [])
    const noted = await db.select().from(syncChanges).where(and(eq(syncChanges.workspaceId, elsewhere.workspaceId), eq(syncChanges.entity, 'preferences')))
    assert.deepEqual(noted.map(({ entityId, userId }) => [entityId, userId]), [[memberId, memberId]])

    const unsafe = { ...theme, colors: { 'editor.background': 'red;} * { display: none' } }
    assert.equal((await member.patch('/account/preferences', { theme: unsafe })).status, 400)
    assert.equal((await member.patch('/account/preferences', { theme: { ...theme, name: 'x'.repeat(2 ** 20) } })).status, 413)
  })

  test('everything that a pull request or a run is made of', async () => {
    const setup = await setUp()
    const { issue, workspaceId, ownerId } = setup
    const { integration, repository, pull, run, opened, branch, notice } = await addPullAndRun(setup)
    const ofRun = [`notification ${notice.id}`, `run ${run.id}`]
    const cases: [string, () => Promise<unknown>, string[]][] = [
      ['the service has another name', () => db.update(integrations).set({ name: 'Other' }).where(eq(integrations.id, integration.id)), [`repository ${repository.id}`]],
      ['the service has another key', () => db.update(integrations).set({ config: { clientId: 'x' } }).where(eq(integrations.id, integration.id)), []],
      ['it was read for the first time', () => db.update(repositories).set({ syncedAt: new Date() }).where(eq(repositories.id, repository.id)), [`repository ${repository.id}`]],
      ['it was read again', () => db.update(repositories).set({ syncedAt: new Date(), etag: 'e', lastEventAt: new Date() }).where(eq(repositories.id, repository.id)), []],
      ['its lines were counted', () => db.update(pullRequests).set({ coreAdditions: 4 }).where(eq(pullRequests.id, pull.id)), [`pull ${pull.id}`]],
      ['nothing new in it', () => db.update(pullRequests).set({ syncedAt: new Date() }).where(eq(pullRequests.id, pull.id)), []],
      ['it is about an issue', () => db.insert(pullRequestIssues).values({ pullRequestId: pull.id, issueId: issue.id, source: 'manual' }), [`pull ${pull.id}`]],
      ['it closes that', () => db.update(pullRequestIssues).set({ closes: true }), [`pull ${pull.id}`]],
      ['it was read again, and still does', () => db.update(pullRequestIssues).set({ closes: true }), []],
      ['it no longer is', () => db.update(pullRequestIssues).set({ removed: true }), [`pull ${pull.id}`]],
      [
        'it is being merged',
        () => db.insert(pullRequestActions).values({ workspaceId, userId: ownerId, pullRequestId: pull.id, repositoryName: 'r', action: 'merge', accountName: 'a', result: 'pending', requestId: randomUUID() }),
        [`pull ${pull.id}`],
      ],
      ['the run needs someone', () => db.update(agentRuns).set({ needs: 'sign_in' }).where(eq(agentRuns.id, run.id)), ofRun],
      ['someone looks at the run', () => db.update(agentRuns).set({ dueAt: new Date(), claimId: randomUUID() }).where(eq(agentRuns.id, run.id)), []],
      ['it has pushed', () => db.insert(agentRunPushes).values({ runId: run.id, repositoryName: 'r', branchName: 'b', publishRequestId: 'p', result: 'unknown' }), ofRun],
      ['that is settled', () => db.update(agentRunPushes).set({ result: 'done' }).where(eq(agentRunPushes.runId, run.id)), ofRun],
      ['it opened a pull request', () => db.update(agentRunBranches).set({ pullRequestNumber: 7 }).where(eq(agentRunBranches.id, branch.id)), ofRun],
      ['it began from a commit', () => db.update(agentRunRepositories).set({ baseSha: 'abc' }).where(eq(agentRunRepositories.id, opened.id)), ofRun],
      ['it was a review', () => db.insert(agentReviews).values({ runId: run.id, number: 7 }), ofRun],
      ['with a verdict', () => db.update(agentReviews).set({ verdict: 'no_issues', posting: 'done' }).where(eq(agentReviews.runId, run.id)), ofRun],
    ]
    for (const [name, act, expected] of cases) assert.deepEqual(await toldAfter(setup, act), expected, name)

    const { rows } = (await bootstrap(setup.owner, setup.asOwner)).body
    const { event, run: shown } = rows.notification.find(({ id }: any) => id === notice.id)
    assert.deepEqual([event, shown.verdict, shown.repositoryIds, shown.pulls], ['needs_you', 'no_issues', [repository.id], [{ repositoryId: repository.id, number: 7 }]])

    // Its pull requests go with it, without being named.
    assert.deepEqual(await toldAfter(setup, () => db.delete(repositories).where(eq(repositories.id, repository.id))), [`-repository ${repository.id}`, ...ofRun])
    assert.deepEqual(await toldAfter(setup, () => db.delete(agentRuns).where(eq(agentRuns.id, run.id))), [`-notification ${notice.id}`, `run ${run.id}`])
  })

  test('what follows from a deletion, and nothing that was rolled back', async () => {
    const setup = await setUp()
    const { owner, member, team, issue, asMember, workspaceId } = setup
    const child = (await owner.post('/issues', { teamId: team.id, title: 'Part', parentKey: 'ENG-1' })).body
    const before = (await bootstrap(member, asMember)).body
    assert.deepEqual(before.rows.notification.map(({ issueId }: any) => issueId), [issue.id])
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.delete(issues)
        throw new Error('no')
      }),
    )
    assert.equal((await changes(member, asMember, before)).body.to, before.version)
    await owner.delete('/issues/ENG-1')
    const { deleted, rows } = (await changes(member, asMember, before)).body
    assert.deepEqual(deleted, { issue: [issue.id], notification: [before.rows.notification[0].id] })
    assert.deepEqual(rows.issue.map(({ id, parentId }: any) => [id, parentId]), [[child.id, null]])
    // The owner is not told of the member's inbox.
    assert.deepEqual((await changes(owner, setup.asOwner, before)).body.deleted, { issue: [issue.id] })
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId))
    assert.deepEqual(await db.select().from(syncChanges).where(eq(syncChanges.workspaceId, workspaceId)), [])
  })
})

describe('versions', () => {
  test('one transaction raises it once, however much it changes', async () => {
    const setup = await setUp()
    const { workspaceId, team } = setup
    const head = async () => (await db.select().from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId)))[0].version
    const before = await head()
    await db.insert(issues).values(Array.from({ length: 20 }, (_, index) => ({ workspaceId, teamId: team.id, key: `ENG-${100 + index}`, title: 'Many' })))
    assert.equal(await head(), before + 1)
  })

  test('follow the order of commits, so that whoever has read one has read all before it', async () => {
    const setup = await setUp()
    const { workspaceId, owner, asOwner } = setup
    let point: Point = (await bootstrap(owner, asOwner)).body
    const seen = new Set<string>()
    let isWriting = true
    const read = async () => {
      const { body } = await changes(owner, asOwner, point)
      for (const { name } of body.rows.label ?? []) seen.add(name)
      point = { ...point, version: body.to }
    }
    const reading = (async () => {
      while (isWriting) await read()
    })()
    await Promise.all(
      Array.from({ length: 8 }, async (_, writer) => {
        for (let round = 0; round < 15; round++) {
          await db.transaction(async (tx) => {
            await tx.insert(labels).values({ workspaceId, name: `${writer}-${round}` })
            // Those that began first are not those that end first.
            await tx.execute(sql`select pg_sleep(${((writer * 7 + round * 3) % 10) / 1000})`)
          })
        }
      }),
    )
    isWriting = false
    await reading
    await read()
    assert.equal([...seen].filter((name) => /^\d+-\d+$/.test(name)).length, 120)
  })

  test('what is committed while a rename waits for its version is renamed, too', { timeout: 10_000 }, async () => {
    const setup = await setUp()
    const { workspaceId, memberId } = setup
    let renaming: Promise<unknown> | undefined
    const id = await db.transaction(async (tx) => {
      const [project] = await tx.insert(projects).values({ workspaceId, name: 'Led', leadId: memberId }).returning()
      await tx.execute(sql`set constraints all immediate`)
      renaming = db.update(users).set({ name: 'Maxi' }).where(eq(users.id, memberId)).execute()
      const isWaiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
      while ((await db.execute<{}>(isWaiting)).rowCount === 0) await new Promise((resolve) => setTimeout(resolve, 5))
      return project.id
    })
    await renaming
    const [{ version }] = await db.select().from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId))
    const [change] = await db.select().from(syncChanges).where(eq(syncChanges.entityId, id))
    assert.equal(change.version, version)
  })

  test('what is only for someone does not wait for a change to their account', async () => {
    const { workspaceId, memberId } = await setUp()
    // Nothing was ever said to them alone, as for those who joined before that was possible.
    await db.delete(syncChanges).where(eq(syncChanges.userId, memberId))
    await db.transaction(async (tx) => {
      await tx.update(users).set({ email: `${randomUUID()}@example.com` }).where(eq(users.id, memberId))
      await db.transaction(async (other) => {
        await other.execute(sql`set local lock_timeout = '2s'`)
        await other.update(workspaceMembers).set({ role: 'owner' }).where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, memberId)))
      })
    })
  })

  test('changes of several workspaces at once do not wait for each other', async () => {
    const setups = [await setUp(), await setUp(), await setUp()]
    const everywhere = setups[0].ownerId
    await db.insert(workspaceMembers).values(setups.slice(1).map(({ workspaceId }) => ({ workspaceId, userId: everywhere, role: 'member' as const })))
    for (let round = 0; round < 10; round++) {
      await db.update(projects).set({ publicSince: new Date() })
      for (const { workspaceId } of setups) await db.insert(projects).values({ workspaceId, name: `P${round}`, publicSince: new Date() })
      await Promise.all([
        updateSettings({ allowPublicProjects: false }),
        db.update(users).set({ name: `Name ${round}` }).where(eq(users.id, everywhere)),
        updateSettings({ allowPublicProjects: false }),
        ...setups.map(({ workspaceId }) => db.insert(labels).values({ workspaceId, name: `L${round}` })),
      ])
    }
  })

  test('a change answers with a version that includes it, for browsers only', async () => {
    const { owner, asOwner, team } = await setUp()
    const { epoch, version } = (await bootstrap(owner, asOwner)).body
    const created = await owner.post('/issues', { teamId: team.id, title: 'Second' })
    const at = Number(created.headers.get('X-Sync-Version'))
    assert.equal(at, version + 1)
    const { to, rows } = (await changes(owner, asOwner, { epoch, version })).body
    assert.ok(to >= at)
    assert.ok(rows.issue.some(({ id }: any) => id === created.body.id))
    assert.equal((await owner.get('/issues')).headers.get('X-Sync-Version'), null)
    assert.equal((await owner.post('/issues', { teamId: team.id })).headers.get('X-Sync-Version'), null)
    const { token } = (await owner.post('/tokens', { name: 'script' })).body
    const byScript = await createClient().request('POST', '/issues', { teamId: team.id, title: 'Third' }, { Authorization: `Bearer ${token}` })
    assert.deepEqual([byScript.status, byScript.headers.get('X-Sync-Version')], [201, null])
  })
})

describe('reading', () => {
  test('is for a browser session, and for whom the page shows', async () => {
    const { owner, member, asOwner, asMember, team } = await setUp()
    const { token } = (await owner.post('/tokens', { name: 'script' })).body
    const query = `since=0&epoch=${randomUUID()}&schema=4`
    for (const path of ['/sync/bootstrap', `/sync/changes?${query}`, `/sync/stream?${query}&viewer=${asOwner}`]) {
      assert.equal((await createClient().request('GET', path, undefined, as(asOwner))).status, 401, path)
      assert.equal((await createClient().request('GET', path, undefined, { ...as(asOwner), Authorization: `Bearer ${token}` })).status, 403, path)
      const { status, body } = await member.request('GET', path, undefined, as(asOwner))
      assert.deepEqual([status, body.error.code], [409, 'viewer_changed'], path)
    }
    assert.equal((await owner.get('/sync/bootstrap')).status, 400)
    assert.equal((await owner.request('GET', '/sync/changes?since=x', undefined, as(asOwner))).status, 400)
    // Also for what a page changes, if it says whom it shows.
    const wrong = await member.request('POST', '/issues', { teamId: team.id, title: 'As someone else' }, as(asOwner))
    assert.deepEqual([wrong.status, wrong.body.error.code], [409, 'viewer_changed'])
    assert.equal((await member.request('POST', '/issues', { teamId: team.id, title: 'As myself' }, as(asMember))).status, 201)
  })

  test('begins anew where it cannot be told what changed', async () => {
    const { owner, asOwner, workspaceId } = await setUp()
    const now: Point = (await bootstrap(owner, asOwner)).body
    const reset = { reset: true, schema: 4 }
    assert.deepEqual((await changes(owner, asOwner, now)).body, { from: now.version, to: now.version, rows: {}, deleted: {}, touched: {} })
    assert.deepEqual((await changes(owner, asOwner, { ...now, version: now.version + 1 })).body, reset)
    assert.deepEqual((await changes(owner, asOwner, { ...now, epoch: randomUUID() })).body, reset)
    assert.deepEqual((await changes(owner, asOwner, now, 5)).body, reset)

    const label = (await owner.post('/labels', { name: 'Gone' })).body
    await db.delete(labels).where(eq(labels.id, label.id))
    await prune(new Date(Date.now() - 60_000))
    assert.deepEqual((await changes(owner, asOwner, now)).body.deleted, { label: [label.id] })
    await prune(new Date(Date.now() + 60_000))
    assert.deepEqual((await changes(owner, asOwner, now)).body, reset)
    const later: Point = (await bootstrap(owner, asOwner)).body
    await owner.post('/labels', { name: 'New' })
    assert.equal((await changes(owner, asOwner, later)).body.rows.label[0].name, 'New')
    await db.insert(labels).values(Array.from({ length: 5001 }, (_, index) => ({ workspaceId, name: `Label ${index}` })))
    assert.deepEqual((await changes(owner, asOwner, later)).body, reset)
  })

  test('begins anew for whoever may see something else than before, and for nobody else', async () => {
    const setup = await setUp()
    const { owner, member, asOwner, asMember, workspaceId, memberId } = setup
    await addPullAndRun(setup)
    const [ofOwner, ofMember] = [(await bootstrap(owner, asOwner)).body, (await bootstrap(member, asMember)).body]
    const isMember = and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, memberId))
    await db.update(workspaceMembers).set({ role: 'owner' }).where(isMember)
    assert.deepEqual((await changes(member, asMember, ofMember)).body, { reset: true, schema: 4 })
    const { rows } = (await changes(owner, asOwner, ofOwner)).body
    assert.deepEqual(rows.member.map(({ id, role }: any) => [id, role]), [[memberId, 'owner']])
    const asNewOwner = (await bootstrap(member, asMember)).body
    assert.equal(asNewOwner.rows.repository[0].error, 'The token of olga@example.com is refused.')
    assert.deepEqual((await changes(member, asMember, asNewOwner)).body.rows, {})

    await db.delete(workspaceMembers).where(isMember)
    await db.insert(workspaceMembers).values({ workspaceId, userId: memberId })
    assert.deepEqual((await changes(member, asMember, asNewOwner)).body, { reset: true, schema: 4 })

    const now = (await bootstrap(owner, asOwner)).body
    await db.execute(sql`select sync_touch(${workspaceId}, 'access', ${workspaceId}, false)`)
    for (const [client, viewer] of [[owner, asOwner], [member, asMember]] as const) assert.deepEqual((await changes(client, viewer, now)).body, { reset: true, schema: 4 })
  })

  test('what changed and may not be seen leaves the copy, unless it was only ever for someone else', () => {
    const row = { id: 'n', userId: 'them', type: 'comment' }
    const batchFor = (userId: string | null) => ({
      ...{ from: 1, to: 3, epoch: randomUUID() },
      changes: [{ entity: 'notification', id: row.id, userId, version: 2 }],
      loaded: { notification: new Map([[row.id, row]]) },
      runs: new Map(),
    })
    const viewer = { userId: 'me', workspaceId: 'w', role: 'member' as const, teamIds: new Set<string>(), teamKeys: new Set<string>() }
    const nothing = { to: 3, rows: {}, touched: {} }
    assert.deepEqual(showBatch(batchFor(null), viewer), { ...nothing, from: 1, deleted: { notification: ['n'] } })
    assert.deepEqual(showBatch(batchFor('them'), viewer), { ...nothing, from: 1, deleted: {} })
    assert.deepEqual(showBatch(batchFor(null), viewer, 2), { ...nothing, from: 2, deleted: {} })
  })

  test('only owners are told what is wrong with a repository', async () => {
    const setup = await setUp()
    await addPullAndRun(setup)
    const errorFor = async (client: Client, viewer: string) => (await bootstrap(client, viewer)).body.rows.repository[0].error
    assert.equal(await errorFor(setup.owner, setup.asOwner), 'The token of olga@example.com is refused.')
    assert.equal(await errorFor(setup.member, setup.asMember), 'Sprout could not read this repository.')
  })

  test('nothing secret is in any row', async () => {
    const setup = await setUp()
    const { integration, repository } = await addPullAndRun(setup)
    await db.update(integrations).set({ secrets: 'SECRET' }).where(eq(integrations.id, integration.id))
    await db.update(repositories).set({ secrets: 'SECRET', etag: 'SECRET' }).where(eq(repositories.id, repository.id))
    await db.update(agentRuns).set({ input: 'SECRET', warnings: ['SECRET'] })
    await db.update(issueEvents).set({ body: 'SECRET' }).where(eq(issueEvents.issueId, setup.issue.id))
    await db.update(issues).set({ description: 'SECRET' }).where(eq(issues.id, setup.issue.id))
    assert.doesNotMatch(JSON.stringify((await bootstrap(setup.owner, setup.asOwner)).body), /SECRET|passwordHash/)
  })
})
