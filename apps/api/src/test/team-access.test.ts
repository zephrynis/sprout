/** Private teams and guests: every way of reading or changing something, as in docs/team-access.md. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { and, eq, isNotNull } from 'drizzle-orm'
import { type Client, PASSWORD, closeDatabase, createClient, signUpInvited, signUpOwner, uniqueEmail } from './helpers.ts'

const { db, pool } = await import('../db/client.ts')
const {
  agentReviews, agentRuns, integrations, connections, issues, notifications, projectTeams, pullRequestEvents, pullRequestIssues, pullRequests, repositories,
  projects, teamMembers, teams, workspaceMembers,
} = await import('../db/schema.ts')
const { problemWith } = await import('../agents/runs.ts')
const { changeStatus, requireStatus } = await import('../issue-changes.ts')

const SECRET = 'Zebra'
let admin: Client

before(async () => {
  admin = (await signUpOwner('Admin')).client
  assert.equal((await admin.patch('/admin/settings', { allowPublicProjects: true })).status, 200)
})
after(closeDatabase)

const createTeam = async (client: Client, name: string, key: string, more: object = {}) => {
  const { status, body } = await client.post('/teams', { name, key, ...more })
  assert.equal(status, 201, JSON.stringify(body))
  return body as { id: string; key: string; isPrivate: boolean }
}
const createIssue = async (client: Client, input: object) => {
  const { status, body } = await client.post('/issues', input)
  assert.equal(status, 201, JSON.stringify(body))
  return body as { id: string; key: string }
}
const createProject = async (client: Client, name: string, teamIds: string[]) => {
  const { status, body } = await client.post('/projects', { name, teamIds })
  assert.equal(status, 201, JSON.stringify(body))
  return body.id as string
}
async function inviteGuest(owner: Client, teamIds: string[], name = 'Gus') {
  const { status, body } = await owner.post('/invites', { role: 'guest', teamIds })
  assert.equal(status, 201, JSON.stringify(body))
  const client = createClient()
  const signedUp = await client.post('/auth/sign-up', { name, email: uniqueEmail(), password: PASSWORD, inviteToken: body.token })
  assert.equal(signedUp.status, 201)
  return { client, id: signedUp.body.user.id as string, role: signedUp.body.role as string }
}

/**
 * Olga owns the workspace. Ina has a private team, SEC, which only she is in. ENG is for everyone, and Gus is a
 * guest in it. OPS is for everyone but Gus. Every secret in SEC has the word Zebra in it.
 */
async function setUp() {
  const { client: olga, session } = await signUpOwner('Olga')
  const { client: ina, session: inas } = await signUpInvited(olga, 'Ina')
  const { client: max, session: maxs } = await signUpInvited(olga, 'Max')
  const eng = await createTeam(olga, 'Engineering', 'ENG')
  const ops = await createTeam(olga, 'Operations', 'OPS')
  const sec = await createTeam(ina, `${SECRET} team`, 'SEC', { isPrivate: true })
  const gus = await inviteGuest(olga, [eng.id])
  const open = await createIssue(olga, { teamId: eng.id, title: 'Open' })
  const other = await createIssue(olga, { teamId: ops.id, title: 'Other' })
  const secret = await createIssue(ina, { teamId: sec.id, title: `${SECRET} issue`, description: `${SECRET} text` })
  const workspaceId = session.workspace.id as string
  return {
    ...{ olga, ina, max, gus: gus.client, eng, ops, sec, open, other, secret, workspaceId },
    ids: { olga: session.user.id as string, ina: inas.user.id as string, max: maxs.user.id as string, gus: gus.id },
  }
}
type Setup = Awaited<ReturnType<typeof setUp>>

/** The copy a web app has of the workspace, which is also what its search works on. */
async function copyOf(client: Client) {
  const { body: session } = await client.get('/auth/session')
  const { status, body } = await client.request('GET', '/sync/bootstrap', undefined, { 'X-Sprout-Viewer': `${session.user.id}.${session.workspace.id}` })
  assert.equal(status, 200)
  return body.rows as Record<string, any[]>
}

/** A repository with one pull request, which is about these issues. */
async function addPull({ workspaceId }: Setup, issueIds: string[]) {
  const [integration] = await db.insert(integrations).values({ provider: 'github', name: 'GitHub', baseUrl: `https://${randomUUID()}.test` }).returning()
  const [connection] = await db.insert(connections).values({ integrationId: integration.id, ownerType: 'workspace', workspaceId, method: 'token', name: 'acme' }).returning()
  const [repository] = await db.insert(repositories).values({ workspaceId, integrationId: integration.id, connectionId: connection.id, hostId: '1', name: 'acme/web', private: false, url: 'https://code.test/acme/web' }).returning()
  const at = new Date()
  const [pull] = await db
    .insert(pullRequests)
    .values({ repositoryId: repository.id, number: 7, title: 'Pull', state: 'open', url: 'https://code.test/acme/web/pull/7', sourceBranch: 'a', targetBranch: 'main', headSha: 'abc', openedAt: at, hostUpdatedAt: at, syncedAt: at })
    .returning()
  for (const issueId of issueIds) await db.insert(pullRequestIssues).values({ pullRequestId: pull.id, issueId, source: 'manual' })
  return { repository, pull }
}

async function addRun({ workspaceId }: Setup, starterId: string, issueKey: string, issueId: string | null, state: 'done' | 'working' = 'done') {
  const [run] = await db
    .insert(agentRuns)
    .values({ workspaceId, issueId, issueKey, starterId, kind: issueKey.startsWith('#') ? 'review' : 'work', state, input: SECRET, branchPrefix: randomUUID(), requestId: randomUUID(), endedAt: new Date() })
    .returning()
  return run
}

/** Sends a request while these changes are made but not yet saved, and saves them once it waits for them or is through. */
async function whileChanging<T>(changes: [string, unknown[]][], send: () => Promise<T>) {
  const holder = await pool.connect()
  let answer: Promise<T>
  try {
    await holder.query('begin')
    for (const [query, values] of changes) await holder.query(query, values)
    let isThrough = false
    answer = send().finally(() => (isThrough = true))
    const deadline = Date.now() + 10_000
    while (!isThrough) {
      const { rows } = await pool.query("select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")
      if (rows[0].waiting > 0) break
      assert.ok(Date.now() < deadline, 'The request neither waited nor ended.')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await holder.query('commit')
  } catch (error) {
    await holder.query('rollback')
    throw error
  } finally {
    holder.release()
  }
  return answer
}
const lockRow = 'select 1 from teams where id = $1 for no key update'
const makePrivate = 'update teams set is_private = true where id = $1'
const lockProject = 'select 1 from projects where id = $1 for no key update'
const makeGuest = "update workspace_members set role = 'guest' where user_id = $1"
const takeOut = 'delete from team_members where team_id = $1 and user_id = $2'

describe('teams', () => {
  let setup: Setup
  beforeEach(async () => void (setup = await setUp()))

  test('a private team exists only for those in it, also not for owners', async () => {
    const { olga, ina, max, gus, sec } = setup
    const keys = async (client: Client) => (await client.get('/teams')).body.map(({ key }: any) => key)
    assert.deepEqual(await Promise.all([olga, max, ina, gus].map(keys)), [['ENG', 'OPS'], ['ENG', 'OPS'], ['ENG', 'OPS', 'SEC'], ['ENG']])
    for (const client of [olga, max, gus]) {
      const unknown = randomUUID()
      const calls = [['POST', 'join'], ['POST', 'leave'], ['GET', 'members'], ['PUT', `members/${setup.ids.max}`], ['DELETE', `members/${setup.ids.ina}`]]
      for (const [method, path] of calls) {
        const [hidden, missing] = [await client.request(method, `/teams/${sec.id}/${path}`), await client.request(method, `/teams/${unknown}/${path}`)]
        assert.deepEqual([hidden.status, hidden.body], [missing.status, missing.body], path)
        assert.ok(hidden.status >= 400)
      }
      assert.ok((await client.patch(`/teams/${sec.id}`, { name: 'Mine' })).status >= 400)
    }
    assert.equal((await ina.get(`/teams/${sec.id}/members`)).body.length, 1)
  })

  test('someone who is added sees all of it, and nothing once they are out', async () => {
    const { ina, max, sec, secret, ids } = setup
    assert.equal((await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)).status, 204)
    assert.equal((await max.get(`/issues/${secret.key}`)).status, 200)
    assert.ok((await copyOf(max)).issue.some(({ id }) => id === secret.id))
    assert.equal((await max.post(`/teams/${sec.id}/leave`)).status, 200)
    assert.equal((await max.get(`/issues/${secret.key}`)).status, 404)
    assert.ok(!JSON.stringify(await copyOf(max)).includes(SECRET))
    assert.equal((await max.post(`/teams/${sec.id}/join`)).status, 404)
  })

  test('only someone in a team makes it private, and shows it again in a browser', async () => {
    const { olga, max, ops, other } = setup
    assert.equal((await max.patch(`/teams/${ops.id}`, { isPrivate: true })).status, 403)
    assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: true })).body.isPrivate, true)
    assert.equal((await max.get(`/issues/${other.key}`)).status, 404)

    const { token } = (await olga.post('/tokens', { name: 'Script' })).body
    const byToken = (body: object) => createClient().request('PATCH', `/teams/${ops.id}`, body, { Authorization: `Bearer ${token}` })
    assert.equal((await byToken({ name: 'Ops' })).status, 200)
    assert.equal((await byToken({ isPrivate: false })).status, 403)
    assert.equal((await max.get(`/issues/${other.key}`)).status, 404)
    assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: false })).status, 200)
    assert.equal((await max.get(`/issues/${other.key}`)).status, 200)
  })

  test('nobody gets into a team that is just becoming private, or through someone who is just taken out', async () => {
    const { olga, ina, max, eng, ops, sec, ids } = setup
    const people = (teamId: string) => db.$count(teamMembers, eq(teamMembers.teamId, teamId))
    for (const [method, path] of [['PUT', `members/${ids.max}`], ['POST', 'join']]) {
      const { status } = await whileChanging([[makePrivate, [ops.id]]], () => max.request(method, `/teams/${ops.id}/${path}`))
      assert.equal(status, 404, path)
      assert.equal(await people(ops.id), 1)
      assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: false })).status, 200)
    }

    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    const added = await whileChanging([[lockRow, [sec.id]], [takeOut, [sec.id, ids.max]]], () => max.request('PUT', `/teams/${sec.id}/members/${ids.olga}`))
    assert.equal(added.status, 404)
    assert.equal(await people(sec.id), 1)

    // Nor through an invite.
    await olga.post(`/teams/${ops.id}/leave`)
    await ina.post(`/teams/${ops.id}/join`)
    const { body: invite } = await olga.post('/invites', { role: 'guest', teamIds: [eng.id, ops.id] })
    const { client: visitor } = await signUpOwner('Vic')
    const accepted = await whileChanging([[makePrivate, [ops.id]]], () => visitor.post('/invites/accept', { token: invite.token }))
    assert.equal(accepted.status, 200)
    assert.deepEqual((await visitor.get('/teams')).body.map(({ key }: any) => key), ['ENG'])
  })

  test('someone who is just removed from the workspace is not left in a team', async () => {
    const { olga, ops, ids } = setup
    const gone = 'delete from workspace_members where user_id = $1'
    const { status } = await whileChanging([[gone, [ids.max]]], () => olga.request('PUT', `/teams/${ops.id}/members/${ids.max}`))
    assert.equal(status, 404)
    assert.equal(await db.$count(teamMembers, and(eq(teamMembers.teamId, ops.id), eq(teamMembers.userId, ids.max))), 0)
  })

  test('its last person who is not a guest stays, whoever tries', async () => {
    const { olga, ina, max, sec, ids } = setup
    const last = (answer: any) => assert.deepEqual([answer.status, answer.body.error.code], [409, 'last_member'])
    last(await ina.post(`/teams/${sec.id}/leave`))
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.gus}`)
    last(await ina.delete(`/teams/${sec.id}/members/${ids.ina}`))
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    // Both at once: one of them has to stay.
    const answers = await Promise.all([ina.post(`/teams/${sec.id}/leave`), max.post(`/teams/${sec.id}/leave`)])
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409])

    // The team is not lost when an owner takes that person out of the workspace, or makes them a guest.
    const [stays] = await db
      .select({ id: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.userId, teamMembers.userId), eq(workspaceMembers.role, 'member')))
      .where(eq(teamMembers.teamId, sec.id))
    assert.equal((await olga.get('/teams')).body.length, 2)
    assert.equal((await olga.delete(`/members/${stays.id}`)).status, 204)
    assert.equal((await olga.get('/teams')).body.length, 3)
  })

  test('is not lost if it becomes private just when its last manager is removed or made a guest', async () => {
    const { olga, ina, max, workspaceId, ids } = setup
    const keys = async () => (await olga.get('/teams')).body.map(({ key }: any) => key)
    const own = await createTeam(max, 'Own', 'OWN')
    const demoted = await whileChanging([[makePrivate, [own.id]]], () => olga.patch(`/members/${ids.max}`, { role: 'guest' }))
    assert.equal(demoted.status, 204)
    assert.ok((await keys()).includes('OWN'))

    const inas = await createTeam(ina, 'Inas', 'INA')
    assert.equal((await whileChanging([[makePrivate, [inas.id]]], () => olga.delete(`/members/${ids.ina}`))).status, 204)
    assert.ok((await keys()).includes('INA'))

    // The team can also be so new that the owner's request did not find it at first.
    const { client: eve, session } = await signUpInvited(olga, 'Eve')
    const id = randomUUID()
    const answer = await whileChanging(
      [
        ['select 1 from workspace_members where user_id = $1 for share', [session.user.id]],
        ["insert into teams (id, workspace_id, name, key, color, is_private) values ($1, $2, 'New', 'NEW', '#22d3ee', true)", [id, workspaceId]],
        ['insert into team_members (team_id, user_id) values ($1, $2)', [id, session.user.id]],
      ],
      () => olga.patch(`/members/${session.user.id}`, { role: 'guest' }),
    )
    assert.equal(answer.status, 204)
    assert.ok((await keys()).includes('NEW'))
    assert.equal((await eve.get('/teams')).body.length, 1)
  })

  test('is not made by someone who is just becoming a guest', async () => {
    const { max, ids } = setup
    const own = await createTeam(max, 'Own', 'OWN')
    const hidden = await whileChanging([[lockRow, [own.id]], [makeGuest, [ids.max]]], () => max.patch(`/teams/${own.id}`, { isPrivate: true }))
    assert.equal(hidden.status, 403)
    assert.equal(await db.$count(teams, and(eq(teams.id, own.id), eq(teams.isPrivate, false))), 1)
    await db.update(workspaceMembers).set({ role: 'member' }).where(eq(workspaceMembers.userId, ids.max))
    const created = await whileChanging([[makeGuest, [ids.max]]], () => max.post('/teams', { name: 'New', key: 'NEW', isPrivate: true }))
    assert.equal(created.status, 403)
    assert.equal(await db.$count(teams, and(eq(teams.workspaceId, setup.workspaceId), eq(teams.key, 'NEW'))), 0)
  })

  test('an owner who does not remove its last manager gets nowhere', async () => {
    const { olga, ina, sec, ids } = setup
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    assert.equal((await olga.delete(`/members/${ids.max}`)).status, 204)
    assert.equal((await olga.get('/teams')).body.length, 2)
    // Refused for an owner, and then nothing else happens either.
    await db.update(workspaceMembers).set({ role: 'owner' }).where(eq(workspaceMembers.userId, ids.ina))
    assert.equal((await olga.patch(`/members/${ids.ina}`, { role: 'guest' })).status, 404)
    assert.equal((await olga.delete(`/members/${ids.ina}`)).status, 404)
    assert.equal((await olga.get('/teams')).body.length, 2)
  })
})

describe('guests', () => {
  let setup: Setup
  beforeEach(async () => void (setup = await setUp()))

  test('see and work with the issues of their teams, and no other team', async () => {
    const { gus, eng, ops, open, other, secret, ids } = setup
    assert.deepEqual((await gus.get('/issues')).body.map(({ key }: any) => key), [open.key])
    const made = await createIssue(gus, { teamId: eng.id, title: 'By a guest', assigneeId: ids.gus })
    assert.equal((await gus.patch(`/issues/${made.key}`, { status: 'done' })).status, 200)
    assert.equal((await gus.post(`/issues/${open.key}/comments`, { body: 'Hello' })).status, 201)
    for (const { key } of [other, secret]) assert.equal((await gus.get(`/issues/${key}`)).status, 404)
    assert.equal((await gus.post('/issues', { teamId: ops.id, title: 'x' })).status, 400)
    assert.equal((await gus.post(`/teams/${ops.id}/join`)).status, 404)
  })

  test('manage nothing', async () => {
    const { gus, eng, ids } = setup
    const project = await createProject(setup.olga, 'Launch', [eng.id])
    const refused: [string, string, object?][] = [
      ['POST', '/teams', { name: 'Mine', key: 'MINE' }],
      ['PATCH', `/teams/${eng.id}`, { name: 'Mine' }],
      ['PATCH', `/teams/${eng.id}`, { isPrivate: true }],
      ['PUT', `/teams/${eng.id}/members/${ids.max}`],
      ['DELETE', `/teams/${eng.id}/members/${ids.olga}`],
      ['POST', '/projects', { name: 'Mine' }],
      ['PATCH', `/projects/${project}`, { name: 'Mine' }],
      ['PUT', `/projects/${project}/public`, { isPublic: true }],
      ['POST', '/labels', { name: 'Mine' }],
      ['POST', '/statuses', { name: 'Mine', category: 'todo' }],
      ['GET', '/invites'],
      ['POST', '/invites'],
      ['PATCH', `/members/${ids.gus}`, { role: 'member' }],
      ['DELETE', `/members/${ids.max}`],
      ['GET', '/repositories'],
      ['GET', '/pull-requests'],
      ['GET', '/agents/settings'],
      ['GET', '/agents/runs?issueKey=ENG-1'],
      ['GET', `/agents/reviews?pullRequestId=${randomUUID()}`],
    ]
    for (const [method, path, body] of refused) assert.equal((await gus.request(method, path, body)).status, 403, `${method} ${path}`)
    assert.deepEqual((await gus.get('/connections?owner=workspace')).body, [])
    // They can go by themselves, and then there is nothing left to see.
    assert.equal((await gus.delete(`/teams/${eng.id}/members/${ids.gus}`)).status, 204)
    assert.deepEqual([(await gus.get('/teams')).body, (await gus.get('/issues')).body, (await gus.get('/projects')).body], [[], [], []])
  })

  test('learn the names of the others, not their addresses', async () => {
    const { gus, ids } = setup
    for (const rows of [(await gus.get('/members')).body, (await copyOf(gus)).member]) {
      assert.deepEqual(rows.map(({ name }: any) => name).sort(), ['Gus', 'Ina', 'Max', 'Olga'])
      assert.deepEqual(rows.filter(({ email }: any) => email !== null).map(({ id }: any) => id), [ids.gus])
    }
  })

  test('become members and guests again by an owner alone, and see at once what goes with it', async () => {
    const { olga, max, gus, other, secret, ids } = setup
    assert.equal((await max.patch(`/members/${ids.gus}`, { role: 'member' })).status, 403)
    assert.equal((await olga.patch(`/members/${ids.gus}`, { role: 'owner' })).status, 400)
    assert.equal((await olga.patch(`/members/${ids.gus}`, { role: 'member' })).status, 204)
    assert.deepEqual([(await gus.get(`/issues/${other.key}`)).status, (await gus.get(`/issues/${secret.key}`)).status], [200, 404])
    assert.equal((await olga.patch(`/members/${ids.gus}`, { role: 'guest' })).status, 204)
    assert.equal((await gus.get(`/issues/${other.key}`)).status, 404)
    assert.equal((await olga.patch(`/members/${ids.olga}`, { role: 'guest' })).status, 404)
    assert.equal((await olga.delete(`/members/${ids.gus}`)).status, 204)
  })

  test('are invited to teams that the inviter sees, then and when they come', async () => {
    const { olga, ina, eng, ops, sec, ids } = setup
    const invite = (body?: object) => olga.post('/invites', body)
    assert.equal((await invite({ role: 'guest', teamIds: [sec.id] })).status, 400)
    assert.equal((await invite({ role: 'guest' })).status, 400)
    assert.equal((await invite({ role: 'member', teamIds: [eng.id] })).status, 400)
    assert.equal((await invite({ role: 'owner' })).status, 400)
    const { body } = await invite({ role: 'guest', teamIds: [eng.id, ops.id] })
    assert.deepEqual([body.role, body.teams.map(({ key }: any) => key)], ['guest', ['ENG', 'OPS']])
    assert.equal((await olga.post('/invites', new File(['{'], 'broken'))).status, 400)
    const listed = (await olga.get('/invites')).body
    assert.deepEqual(listed.at(-1).teams.map(({ key }: any) => key), ['ENG', 'OPS'])

    // Olga is put out of a team that has become private before the invite is used.
    await ina.post(`/teams/${ops.id}/join`)
    await ina.patch(`/teams/${ops.id}`, { isPrivate: true })
    await ina.delete(`/teams/${ops.id}/members/${ids.olga}`)
    assert.deepEqual((await olga.get('/invites')).body.at(-1).teams.map(({ key }: any) => key), ['ENG'])
    const { client: visitor } = await signUpOwner('Vic')
    const accepted = await visitor.post('/invites/accept', { token: body.token })
    assert.equal(accepted.body.role, 'guest')
    assert.deepEqual((await visitor.get('/teams')).body.map(({ key }: any) => key), ['ENG'])
  })

  test('an invite changes nothing for someone who is there already', async () => {
    const { olga, max, gus, eng } = setup
    const [forGuests, forMembers] = [(await olga.post('/invites', { role: 'guest', teamIds: [eng.id] })).body, (await olga.post('/invites')).body]
    assert.equal((await max.post('/invites/accept', { token: forGuests.token })).body.role, 'member')
    assert.equal((await gus.post('/invites/accept', { token: forMembers.token })).body.role, 'guest')
  })
})

describe('issues', () => {
  let setup: Setup
  beforeEach(async () => void (setup = await setUp()))

  test('of a hidden team cannot be read or changed in any way, by key or id', async () => {
    const { olga, max, gus, ina, secret, sec } = setup
    const { body: upload } = await ina.post(`/issues/${secret.key}/attachments`, { name: 'a.png', size: 1 })
    for (const client of [olga, max, gus]) {
      for (const name of [secret.key, secret.id]) {
        const calls: [string, string, unknown?][] = [
          ['GET', ''],
          ['PATCH', '', { title: 'Mine' }],
          ['DELETE', ''],
          ['POST', '/comments', { body: 'x' }],
          ['POST', '/attachments', { name: 'b.png', size: 1 }],
          ['PUT', `/attachments/${upload.id}`, new File(['x'], 'a.png')],
          ['GET', `/attachments/${upload.id}`],
        ]
        for (const [method, path, body] of calls) {
          const { status, body: answer } = await client.request(method, `/issues/${name}${path}`, body)
          assert.deepEqual([status, answer.error.message], [404, 'Issue not found.'], `${method} ${path}`)
        }
      }
      assert.deepEqual((await client.get(`/issues?teamId=${sec.id}`)).body, [])
      assert.ok(!JSON.stringify((await client.get('/issues')).body).includes(SECRET))
      const [hidden, missing] = await Promise.all([sec.id, randomUUID()].map((teamId) => client.post('/issues', { teamId, title: 'x' })))
      assert.deepEqual([hidden.status, hidden.body], [missing.status, missing.body])
    }
    assert.equal((await ina.get(`/issues/${secret.key}`)).body.title, `${SECRET} issue`)
  })

  test('show their files to those who see them, or another text that shows the same file', async () => {
    const { olga, ina, gus, sec, open, other, secret } = await setUp()
    const upload = async (client: Client, issueId: string) => {
      const { status, body } = await client.post(`/issues/${issueId}/attachments`, { name: 'a.png', size: 1 })
      assert.equal(status, 201)
      assert.equal((await client.request('PUT', body.uploadUrl.replace('/api', ''), new File(['a'], 'a.png'), { 'Content-Type': 'application/octet-stream' })).status, 204)
      return `/issues/${issueId}/attachments/${body.id}`
    }
    const statuses = async (path: string) => Promise.all([ina, olga, gus].map(async (client) => (await client.get(path)).status))
    assert.equal((await olga.post(`/issues/${secret.id}/attachments`, { name: 'a.png', size: 1 })).status, 404)

    const file = await upload(ina, secret.id)
    await ina.patch(`/issues/${secret.key}`, { description: `![a](/api${file})` })
    assert.deepEqual(await statuses(file), [200, 404, 404])
    await ina.post(`/issues/${other.key}/comments`, { body: `![a](/api${file})` })
    assert.deepEqual(await statuses(file), [200, 200, 404])
    await ina.patch(`/issues/${open.key}`, { description: `![a](/api${file})` })
    assert.deepEqual(await statuses(file), [200, 200, 200])

    const planned = await upload(ina, secret.id)
    await createProject(ina, 'Hidden', [sec.id]).then((id) => ina.patch(`/projects/${id}`, { description: `![a](/api${planned})` }))
    await ina.delete(`/issues/${secret.key}`)
    assert.deepEqual(await statuses(planned), [200, 404, 404])
  })

  test('are only given to people who see them', async () => {
    const { olga, ina, open, other, secret, sec, ids } = setup
    for (const assigneeId of [ids.max, ids.gus]) {
      assert.equal((await ina.patch(`/issues/${secret.key}`, { assigneeId })).status, 400)
      assert.equal((await ina.post('/issues', { teamId: sec.id, title: 'x', assigneeId })).status, 400)
    }
    assert.equal((await olga.patch(`/issues/${other.key}`, { assigneeId: ids.gus })).status, 400)
    assert.equal((await olga.patch(`/issues/${open.key}`, { assigneeId: ids.gus })).status, 200)
    // Someone who has it keeps it, and it can still be edited together with that.
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    await ina.patch(`/issues/${secret.key}`, { assigneeId: ids.max })
    await ina.delete(`/teams/${sec.id}/members/${ids.max}`)
    assert.equal((await ina.patch(`/issues/${secret.key}`, { title: 'New', assigneeId: ids.max })).status, 200)
  })

  test('do not tell of a hidden parent or hidden sub-issues', async () => {
    const { olga, ina, eng, sec, open, secret } = setup
    const child = await createIssue(ina, { teamId: eng.id, title: 'Child', parentKey: secret.key })
    const hiddenChild = await createIssue(ina, { teamId: sec.id, title: `${SECRET} child`, parentKey: open.key })
    await createIssue(olga, { teamId: eng.id, title: 'Seen child', parentKey: open.key })

    const seen = (await olga.get(`/issues/${child.key}`)).body
    assert.equal(seen.parent, null)
    assert.ok(!JSON.stringify(seen).includes('SEC-'), 'nor does its history')
    assert.equal((await ina.get(`/issues/${child.key}`)).body.parent.key, secret.key)
    const parent = (await olga.get(`/issues/${open.key}`)).body
    assert.deepEqual([parent.subIssues.map(({ title }: any) => title), parent.subIssueCount], [['Seen child'], 1])
    assert.equal((await ina.get(`/issues/${open.key}`)).body.subIssueCount, 2)
    assert.equal((await olga.get(`/issues?parentKey=${open.key}`)).body.length, 1)
    assert.equal((await olga.get(`/issues?parentKey=${secret.key}`)).status, 400)
    const rows = (await copyOf(olga)).issue
    assert.equal(rows.find(({ id }) => id === child.id).parentId, null)
    assert.ok(!rows.some(({ id }) => id === hiddenChild.id))

    // Naming one is the same as naming none that exists.
    const [hidden, missing] = [await olga.patch(`/issues/${open.key}`, { parentKey: secret.key }), await olga.patch(`/issues/${open.key}`, { parentKey: 'ENG-999' })]
    assert.deepEqual([hidden.status, hidden.body], [missing.status, missing.body])
    // Nobody undoes by accident what they are not shown.
    for (const parentKey of [null, open.key]) assert.equal((await olga.patch(`/issues/${child.key}`, { parentKey })).status, 400)
    assert.equal((await ina.get(`/issues/${child.key}`)).body.parent.key, secret.key)
    assert.equal((await ina.patch(`/issues/${child.key}`, { parentKey: null })).status, 200)
  })

  test('keep what the history says of a hidden parent to those who see it, also once that is gone', async () => {
    const { olga, ina, eng, secret } = setup
    const child = await createIssue(ina, { teamId: eng.id, title: 'Child', parentKey: secret.key })
    await ina.delete(`/issues/${secret.key}`)
    const types = async (client: Client) => (await client.get(`/issues/${child.key}`)).body.activity.map(({ type }: any) => type)
    assert.deepEqual(await types(ina), ['created', 'parent_set', 'parent_removed'])
    assert.deepEqual(await types(olga), ['created'])
  })
})

describe('relations', () => {
  const LISTS = ['blockedBy', 'blocking', 'related'] as const

  test('only name issues that the person sees, and take seeing both to change', async () => {
    const { olga, ina, max, gus, sec, eng, open, other, secret } = await setUp()
    const second = await createIssue(ina, { teamId: sec.id, title: `${SECRET} second` })
    const third = await createIssue(ina, { teamId: sec.id, title: `${SECRET} third` })
    const visible = await createIssue(olga, { teamId: eng.id, title: 'Visible' })
    const relate = (client: Client, key: string, to: string, type: string) => client.request('PUT', `/issues/${key}/relations/${to}`, { type })
    for (const [{ key }, type] of [[secret, 'blocked_by'], [second, 'blocking'], [third, 'related']] as const) assert.equal((await relate(ina, open.key, key, type)).status, 200)
    assert.equal((await relate(olga, open.key, visible.key, 'related')).status, 200)
    // Gus does not see this one.
    assert.equal((await relate(olga, open.key, other.key, 'blocking')).status, 200)

    const shown = async (client: Client) => {
      const { body } = await client.get(`/issues/${open.key}`)
      const row = (await copyOf(client)).issue.find(({ id }) => id === open.id)
      const lists = LISTS.map((list) => body[list].map(({ id }: any) => id).sort())
      assert.deepEqual(lists, [row.blockedByIds, row.blockingIds, row.relatedIds])
      return { lists, history: body.activity.flatMap(({ target }: any) => target ?? []).sort(), all: JSON.stringify([body, row]) }
    }
    const ofIna = await shown(ina)
    assert.deepEqual(ofIna.lists, [[secret.id], [second.id, other.id].sort(), [third.id, visible.id].sort()])
    assert.deepEqual(ofIna.history, [secret.key, second.key, third.key, visible.key, other.key].sort())
    for (const client of [olga, max]) {
      const { lists, history, all } = await shown(client)
      assert.deepEqual([lists, history], [[[], [other.id], [visible.id]], [other.key, visible.key].sort()])
      for (const { id } of [secret, second, third]) assert.ok(!all.includes(id))
      assert.ok(!all.includes(SECRET))
    }
    const ofGus = await shown(gus)
    assert.deepEqual([ofGus.lists, ofGus.history], [[[], [], [visible.id]], [visible.key]])

    // From either side, a hidden issue is the same as none.
    for (const client of [olga, max, gus]) {
      for (const named of [secret.key, secret.id]) {
        for (const [key, to, missing] of [[open.key, named, [open.key, 'SEC-99']], [named, open.key, ['SEC-99', open.key]]] as const) {
          const [answer, none] = [await relate(client, key, to, 'related'), await relate(client, missing[0], missing[1], 'related')]
          assert.deepEqual([answer.status, answer.body], [404, none.body])
          assert.equal((await client.delete(`/issues/${key}/relations/${to}`)).status, 404)
        }
      }
    }
    assert.deepEqual((await shown(ina)).lists, ofIna.lists)
  })

  test('end when one of the issues is deleted, also for those who see only the other', async () => {
    const { olga, ina, open, secret } = await setUp()
    assert.equal((await ina.request('PUT', `/issues/${open.key}/relations/${secret.key}`, { type: 'blocking' })).status, 200)
    const types = async (client: Client, key: string) => (await client.get(`/issues/${key}`)).body.activity.map(({ type }: any) => type)
    assert.equal((await olga.delete(`/issues/${open.key}`)).status, 204)
    assert.deepEqual((await ina.get(`/issues/${secret.key}`)).body.blockedBy, [])
    assert.deepEqual(await types(ina, secret.key), ['created', 'blocked_by_added', 'blocked_by_removed'])
  })
})

describe('projects of several teams', () => {
  let setup: Setup
  beforeEach(async () => void (setup = await setUp()))

  test('show each person the teams and issues they see, and count no others', async () => {
    const { olga, ina, gus, eng, ops, sec } = setup
    const project = await createProject(ina, 'Launch', [eng.id, ops.id, sec.id])
    for (const [client, teamId] of [[ina, sec.id], [olga, ops.id], [olga, eng.id]] as const) await createIssue(client, { teamId, title: SECRET, projectId: project, status: 'done' })
    for (const [client, keys] of [[ina, ['ENG', 'OPS', 'SEC']], [olga, ['ENG', 'OPS']], [gus, ['ENG']]] as const) {
      const { body } = await client.get(`/projects/${project}`)
      assert.deepEqual([body.teams.map(({ key }: any) => key), body.issueCount, body.doneCount], [keys, keys.length, keys.length])
      assert.equal((await client.get(`/issues?projectId=${project}`)).body.length, keys.length)
      assert.equal((await copyOf(client)).project[0].teamIds.length, keys.length)
    }
    assert.deepEqual((await olga.get(`/projects?teamId=${sec.id}`)).body, [])
  })

  test('are hidden with their last visible team, and cannot be changed or used then', async () => {
    const { olga, max, gus, ina, eng, ops, sec, open } = setup
    const [hidden, notForGuests, ofNobody] = [await createProject(ina, `${SECRET} project`, [sec.id]), await createProject(olga, 'Ops', [ops.id]), await createProject(olga, 'All', [])]
    const names = async (client: Client) => (await client.get('/projects')).body.map(({ name }: any) => name)
    assert.deepEqual(await Promise.all([olga, max, gus].map(names)), [['All', 'Ops'], ['All', 'Ops'], []])
    assert.deepEqual((await copyOf(max)).project.map(({ id }) => id).sort(), [notForGuests, ofNobody].sort())
    assert.deepEqual((await copyOf(gus)).project, [])
    assert.equal((await olga.get(`/projects/${hidden}`)).status, 404)
    assert.equal((await olga.patch(`/projects/${hidden}`, { name: 'x' })).status, 404)
    assert.equal((await olga.request('PUT', `/projects/${hidden}/public`, { isPublic: true })).status, 404)
    for (const [client, projectId] of [[olga, hidden], [gus, notForGuests]] as const) {
      assert.equal((await client.patch(`/issues/${open.key}`, { projectId })).status, 400)
      assert.equal((await client.post('/issues', { teamId: eng.id, title: 'x', projectId })).status, 400)
    }
  })

  test('keep the teams that whoever changes them does not see', async () => {
    const { olga, ina, eng, ops, sec } = setup
    const project = await createProject(ina, 'Launch', [eng.id, sec.id])
    const changed = await olga.patch(`/projects/${project}`, { teamIds: [ops.id] })
    assert.deepEqual(changed.body.teams.map(({ key }: any) => key), ['OPS'])
    assert.deepEqual((await ina.get(`/projects/${project}`)).body.teams.map(({ key }: any) => key), ['OPS', 'SEC'])
    assert.equal((await olga.patch(`/projects/${project}`, { teamIds: [sec.id] })).status, 400)
    // It would be gone for them.
    assert.equal((await olga.patch(`/projects/${project}`, { teamIds: [] })).status, 400)
    assert.equal((await olga.get(`/projects/${project}`)).body.teams.length, 1)
  })

  test('are not taken from everyone by an issue of a private team', async () => {
    const { olga, ina, secret } = setup
    const project = await createProject(olga, 'All', [])
    assert.equal((await ina.patch(`/issues/${secret.key}`, { projectId: project })).status, 200)
    const { status, body } = await olga.get(`/projects/${project}`)
    assert.deepEqual([status, body.issueCount], [200, 0])
    assert.equal((await ina.get(`/projects/${project}`)).body.issueCount, 1)
  })

  test('are not shown to others by an issue of another team, if all of theirs are private', async () => {
    const { olga, ina, max, gus, eng, ops, sec, open } = setup
    const project = await createProject(ina, `${SECRET} project`, [sec.id])
    const created = await createIssue(ina, { teamId: eng.id, title: 'Created', projectId: project })
    assert.equal((await ina.patch(`/issues/${open.key}`, { projectId: project })).status, 200)
    // Another private team is not told either.
    const own = await createTeam(ina, 'Own', 'OWN', { isPrivate: true })
    await ina.request('PUT', `/teams/${own.id}/members/${setup.ids.max}`)
    await createIssue(ina, { teamId: own.id, title: 'Own', projectId: project })
    for (const client of [olga, max, gus]) {
      assert.equal((await client.get(`/projects/${project}`)).status, 404)
      for (const { key } of [created, open]) assert.equal((await client.get(`/issues/${key}`)).body.project, null)
      assert.ok(!JSON.stringify(await copyOf(client)).includes(SECRET))
    }
    const { body } = await ina.get(`/projects/${project}`)
    assert.deepEqual([body.teams.map(({ key }: any) => key), body.issueCount], [['SEC'], 3])

    // One that others see anyway still gets the team, whether that is private or not.
    const shared = await createProject(ina, 'Shared', [ops.id, sec.id])
    for (const teamId of [eng.id, own.id]) await createIssue(ina, { teamId, title: 'Shared', projectId: shared })
    assert.deepEqual((await ina.get(`/projects/${shared}`)).body.teams.map(({ key }: any) => key).sort(), ['ENG', 'OPS', 'OWN', 'SEC'])
  })

  test('do not lose an issue to someone who sees it, but not its project', async () => {
    const { olga, ina, max, gus, eng, sec, open } = setup
    const [hidden, shared] = [await createProject(ina, `${SECRET} project`, [sec.id]), await createProject(olga, 'Shared', [eng.id])]
    assert.equal((await ina.patch(`/issues/${open.key}`, { projectId: hidden })).status, 200)
    for (const client of [olga, max, gus]) {
      for (const projectId of [shared, null]) {
        const { status, body } = await client.patch(`/issues/${open.key}`, { projectId, title: 'Changed' })
        assert.equal(status, 400)
        assert.match(JSON.stringify(body), /in a project you cannot see/)
        assert.ok(!JSON.stringify(body).includes(SECRET))
      }
    }
    const { body } = await ina.get(`/issues/${open.key}`)
    assert.deepEqual([body.project.id, body.title], [hidden, 'Open'])

    // Everything else about the issue can still be changed, and so can the project by those who see it.
    assert.equal((await gus.patch(`/issues/${open.key}`, { title: 'Renamed' })).status, 200)
    assert.equal((await ina.get(`/issues/${open.key}`)).body.project.id, hidden)
    assert.equal((await ina.patch(`/issues/${open.key}`, { projectId: shared })).status, 200)
    assert.equal((await gus.patch(`/issues/${open.key}`, { projectId: null })).status, 200)
  })

  test('do not become readable for the public again by an issue of another team', async () => {
    const { olga, ops, eng, open } = setup
    const project = await createProject(olga, 'Launch', [ops.id])
    assert.equal((await olga.request('PUT', `/projects/${project}/public`, { isPublic: true })).status, 200)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    const visit = async () => (await createClient().get(`/public/projects/${project}`)).status
    assert.equal(await visit(), 404)
    await createIssue(olga, { teamId: eng.id, title: 'New', projectId: project })
    assert.equal((await olga.patch(`/issues/${open.key}`, { projectId: project, confirmPublic: true })).status, 200)
    assert.equal(await visit(), 404)
  })
})

describe('notifications', () => {
  test('only reach those who see the issue, and are hidden once they do not', async () => {
    const setup = await setUp()
    const { olga, ina, max, gus, sec, open, secret, workspaceId, ids } = setup
    const username = `max${Date.now()}`
    await max.patch('/account', { username })
    const inbox = async (client: Client) => (await client.get('/notifications?include=pull_requests,agents')).body.length

    // Not by a mention.
    await ina.post(`/issues/${secret.key}/comments`, { body: `@${username} ${SECRET}` })
    await ina.patch(`/issues/${secret.key}`, { description: `@${username}` })
    assert.equal(await inbox(max), 0)
    assert.ok(!(await ina.get(`/issues/${secret.key}`)).body.activity.some(({ type }: any) => type === 'mentioned'))

    // Nor for having had to do with it before.
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    await ina.patch(`/issues/${secret.key}`, { assigneeId: ids.max })
    await max.post(`/issues/${secret.key}/comments`, { body: 'Yes' })
    await ina.post(`/issues/${secret.key}/comments`, { body: `@${username}` })
    assert.equal(await inbox(max), 2)
    assert.equal((await copyOf(max)).notification.length, 2)
    await ina.delete(`/teams/${sec.id}/members/${ids.max}`)
    assert.equal(await inbox(max), 0)
    assert.equal((await copyOf(max)).notification.length, 0)
    await ina.post(`/issues/${secret.key}/comments`, { body: SECRET })
    await db.transaction(async (tx) => {
      const done = await requireStatus(tx, workspaceId, { category: 'done' })
      const [issue] = await tx.select().from(issues).where(eq(issues.id, secret.id))
      await changeStatus(tx, issue, done, { userId: null })
    })
    assert.equal(await db.$count(notifications, and(eq(notifications.userId, ids.max), eq(notifications.issueId, secret.id))), 2)

    // A guest hears of issues, and not of pull requests or runs that they had a part in before.
    await olga.patch(`/issues/${open.key}`, { assigneeId: ids.gus })
    const { pull } = await addPull(setup, [])
    const [event] = await db.insert(pullRequestEvents).values({ pullRequestId: pull.id, type: 'merged', key: 'merged' }).returning()
    const run = await addRun(setup, ids.gus, open.key, open.id)
    await db.insert(notifications).values([
      { workspaceId, userId: ids.gus, type: 'pull_request', pullRequestEventId: event.id },
      { workspaceId, userId: ids.gus, type: 'agent', agentRunId: run.id },
    ])
    assert.equal(await inbox(gus), 1)
    assert.equal((await copyOf(gus)).notification.length, 1)
  })
})

describe('pull requests', () => {
  test('show the links to issues that someone sees, and no others', async () => {
    const setup = await setUp()
    const { olga, ina, gus, open, secret } = setup
    const { pull } = await addPull(setup, [open.id, secret.id])
    const path = `/pull-requests/${pull.id}`
    for (const [client, keys] of [[olga, [open.key]], [ina, [open.key, secret.key]]] as const) {
      assert.deepEqual((await client.get(path)).body.issues.map(({ key }: any) => key), keys)
      assert.deepEqual((await client.get('/pull-requests')).body.pullRequests[0].issues, keys)
      assert.equal((await copyOf(client)).pull[0].issueIds.length, keys.length)
    }
    for (const method of ['PUT', 'DELETE']) assert.equal((await olga.request(method, `${path}/issues/${secret.key}`)).status, 404)
    assert.equal((await ina.get(`/issues/${secret.key}`)).body.pullRequests.length, 1)

    // A guest has them from the issue alone.
    assert.deepEqual((await gus.get(`/issues/${open.key}`)).body.pullRequests.map(({ title }: any) => title), ['Pull'])
    assert.equal((await gus.get(path)).status, 403)
    const copy = await copyOf(gus)
    assert.deepEqual([copy.repository, copy.pull], [[], []])
  })
})

describe('tokens and MCP', () => {
  test('see what their person sees at that moment', async () => {
    const { olga, max, gus, ina, sec, open, other, secret, ids } = await setUp()
    const tokenOf = async (client: Client) => (await client.post('/tokens', { name: 'Script' })).body.token as string
    const call = async (token: string, name: string, args: object = {}) => {
      const { body } = await createClient().request('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, {
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      })
      return body.result.content[0].text as string
    }
    const { body: listed } = await createClient().request('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Accept: 'application/json, text/event-stream', Authorization: `Bearer ${await tokenOf(olga)}` })
    const names: string[] = listed.result.tools.map(({ name }: any) => name)
    const [list, get] = [names.find((name) => /^list_issues$/.test(name))!, names.find((name) => /^get_issue$/.test(name))!]

    const [ofMax, ofGus] = [await tokenOf(max), await tokenOf(gus)]
    for (const token of [ofMax, ofGus]) {
      const read = (path: string) => createClient().request('GET', path, undefined, { Authorization: `Bearer ${token}` })
      assert.equal((await read(`/issues/${secret.key}`)).status, 404)
      // Every tool that takes nothing, and those that name the issue.
      for (const name of names.filter((one) => one.startsWith('list_') || /overview|workspace/.test(one))) assert.ok(!(await call(token, name)).includes(SECRET), name)
      assert.match(await call(token, get, { key: secret.key }), /not found/i)
      for (const [name, args] of [['update_issue', { title: 'Mine' }], ['add_comment', { body: 'x' }], ['delete_issue', {}]] as const) {
        assert.match(await call(token, name, { key: secret.key, ...args }), /not found/i, name)
      }
      assert.match(await call(token, 'create_issue', { team: 'SEC', title: 'x' }), /No team with ID/)
    }
    assert.ok((await call(ofMax, list)).includes(other.key))
    const forGus = await call(ofGus, list)
    assert.ok(forGus.includes(open.key) && !forGus.includes(other.key))

    // The same token, once its person is let in and put out again.
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    assert.ok((await call(ofMax, get, { key: secret.key })).includes(SECRET))
    await ina.delete(`/teams/${sec.id}/members/${ids.max}`)
    assert.match(await call(ofMax, get, { key: secret.key }), /not found/i)
    await olga.patch(`/members/${ids.max}`, { role: 'guest' })
    assert.ok(!(await call(ofMax, list)).includes(other.key))
  })
})

describe('runs of agents', () => {
  let setup: Setup
  beforeEach(async () => void (setup = await setUp()))

  test('are found by those who see the issue, also once it is gone', async () => {
    const { olga, ina, max, gus, open, secret, ids } = setup
    const [hidden, shown] = [await addRun(setup, ids.ina, secret.key, secret.id), await addRun(setup, ids.max, open.key, open.id)]
    const read = async (client: Client, { id }: { id: string }) => (await client.get(`/agents/runs/${id}`)).status
    const check = async () => {
      assert.deepEqual(await Promise.all([ina, olga, max].map((client) => read(client, hidden))), [200, 404, 404])
      for (const [method, path] of [['GET', 'log'], ['GET', 'protection'], ['GET', 'unclear-push'], ['POST', 'stop']]) {
        assert.equal((await olga.request(method, `/agents/runs/${hidden.id}/${path}`)).status, 404, path)
      }
    }
    await check()
    assert.equal(await read(olga, shown), 200)
    assert.equal((await olga.get(`/agents/runs?issueKey=${secret.key}`)).status, 404)
    assert.equal((await olga.post('/agents/runs/preview', { issueKey: secret.key })).status, 404)
    await ina.delete(`/issues/${secret.key}`)
    await check()
    assert.equal(await read(gus, shown), 403)
  })

  test('are not heard of by others when they change', async () => {
    const { olga, ina, secret, workspaceId, ids } = setup
    const run = await addRun(setup, ids.ina, secret.key, secret.id)
    const touched = async (client: Client, userId: string) => {
      const viewer = { 'X-Sprout-Viewer': `${userId}.${workspaceId}` }
      const { epoch, version, schema } = (await client.request('GET', '/sync/bootstrap', undefined, viewer)).body
      await db.update(agentRuns).set({ needs: randomUUID() }).where(eq(agentRuns.id, run.id))
      return (await client.request('GET', `/sync/changes?since=${version}&epoch=${epoch}&schema=${schema}`, undefined, viewer)).body.touched
    }
    assert.deepEqual(await touched(ina, ids.ina), { run: [run.id] })
    assert.deepEqual(await touched(olga, ids.olga), {})
  })

  test('reviews are for everyone but guests', async () => {
    const { olga, max, gus, ids } = setup
    const { repository } = await addPull(setup, [])
    const run = await addRun(setup, ids.max, '#7', null)
    await db.insert(agentReviews).values({ runId: run.id, number: 7 })
    assert.ok(repository)
    assert.deepEqual(await Promise.all([olga, max, gus].map(async (client) => (await client.get(`/agents/runs/${run.id}`)).status)), [200, 200, 403])
  })

  test('may not go on once their starter does not see the issue or is a guest', async () => {
    const { olga, ina, sec, secret, workspaceId, ids } = setup
    await ina.request('PUT', `/teams/${sec.id}/members/${ids.max}`)
    const problem = () => problemWith(db, { workspaceId, userId: ids.max, issueKey: secret.key }, [])
    assert.equal(await problem(), 'Agents are turned off in this workspace.')
    await ina.delete(`/teams/${sec.id}/members/${ids.max}`)
    assert.equal(await problem(), 'The person who started it can no longer see the issue.')
    await olga.patch(`/members/${ids.max}`, { role: 'guest' })
    assert.equal(await problem(), 'Guests of a workspace cannot use agents.')
    assert.equal(await problemWith(db, { workspaceId, userId: ids.max, issueKey: '#7' }, []), 'Guests of a workspace cannot use agents.')
  })
})

describe('public projects', () => {
  const read = (path: string) => createClient().get(`/public/projects/${path}`)

  test('show nothing of a private team, from the moment it is one', async () => {
    const { olga, ina, eng, ops, sec, other } = await setUp()
    const project = await createProject(ina, 'Launch', [eng.id, ops.id, sec.id])
    await createIssue(ina, { teamId: sec.id, title: SECRET, projectId: project })
    assert.equal((await olga.request('PUT', `/projects/${project}/public`, { isPublic: true })).status, 200)
    await olga.patch(`/issues/${other.key}`, { projectId: project, confirmPublic: true })
    const page = async () => {
      const { body } = await read(project)
      return [body.project.teams.map(({ key }: any) => key), body.project.issueCount, body.issues.map(({ key }: any) => key)]
    }
    assert.deepEqual(await page(), [['ENG', 'OPS'], 1, [other.key]])
    assert.equal((await read(`${project}/issues/SEC-2`)).status, 404)

    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    assert.deepEqual(await page(), [['ENG'], 0, []])
    assert.equal((await read(`${project}/issues/${other.key}`)).status, 404)

    // Its issues would be on the internet from then on.
    const refused = await olga.patch(`/teams/${ops.id}`, { isPrivate: false })
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'confirm_public'])
    assert.deepEqual(await page(), [['ENG'], 0, []])
    assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: false, confirmPublic: true })).status, 200)
    assert.deepEqual(await page(), [['ENG', 'OPS'], 1, [other.key]])
  })

  test('are not public while all their teams are private', async () => {
    const { olga, ops } = await setUp()
    const project = await createProject(olga, 'Launch', [ops.id])
    const share = () => olga.request('PUT', `/projects/${project}/public`, { isPublic: true })
    assert.equal((await share()).status, 200)
    assert.equal((await read(project)).status, 200)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    assert.equal((await read(project)).status, 404)
    assert.deepEqual([(await share()).status, (await share()).body.error.code], [409, 'private_teams'])
    assert.equal((await olga.request('PUT', `/projects/${project}/public`, { isPublic: false })).status, 200)
    assert.equal(await db.$count(projectTeams, eq(projectTeams.projectId, project)), 1)
  })

  const share = async (client: Client, id: string) => assert.equal((await client.request('PUT', `/projects/${id}/public`, { isPublic: true })).status, 200)
  const isShared = async (id: string) => (await db.$count(projects, and(eq(projects.id, id), isNotNull(projects.publicSince)))) === 1

  test('do not come back by themselves once all their teams were private', async () => {
    const { olga, max, eng, ops, ids } = await setUp()
    // Showing the team again. The project has none of its issues, so nothing would have asked.
    const first = await createProject(olga, 'First', [ops.id])
    await share(olga, first)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    assert.equal((await olga.get(`/projects/${first}`)).body.publicSince, null)
    await olga.patch(`/projects/${first}`, { description: SECRET })
    assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: false })).status, 200)
    assert.equal((await read(first)).status, 404)

    // Changing its teams, to others or to none, as someone who could not share it.
    await olga.request('PUT', `/teams/${ops.id}/members/${ids.max}`)
    for (const teamIds of [[eng.id], []]) {
      const project = await createProject(olga, `Second ${teamIds.length}`, [ops.id])
      await share(olga, project)
      await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
      assert.equal((await max.patch(`/projects/${project}`, { teamIds })).status, 200)
      assert.equal((await read(project)).status, 404)
      assert.equal((await olga.patch(`/teams/${ops.id}`, { isPrivate: false })).status, 200)
    }

    // Losing its last team that is not private to a change of its teams.
    const third = await createProject(olga, 'Third', [eng.id])
    await share(olga, third)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    assert.equal((await olga.patch(`/projects/${third}`, { teamIds: [ops.id] })).body.publicSince, null)
    await olga.patch(`/projects/${third}`, { teamIds: [eng.id] })
    assert.equal((await read(third)).status, 404)
    await share(olga, third)
    assert.equal((await read(third)).status, 200)
  })

  test('stay public while one of their teams is not private', async () => {
    const { olga, eng, ops } = await setUp()
    const project = await createProject(olga, 'Launch', [eng.id, ops.id])
    await share(olga, project)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: true })
    await olga.patch(`/projects/${project}`, { teamIds: [eng.id] })
    assert.equal((await read(project)).status, 200)
  })

  test('stop being shared also if two things change at once', async () => {
    const { olga, eng, ops, open } = await setUp()
    // Both of its teams become private.
    const both = await createProject(olga, 'Both', [eng.id, ops.id])
    await share(olga, both)
    assert.equal((await whileChanging([[makePrivate, [ops.id]], [lockProject, [both]]], () => olga.patch(`/teams/${eng.id}`, { isPrivate: true }))).status, 200)
    assert.equal(await isShared(both), false)
    for (const { id } of [eng, ops]) await olga.patch(`/teams/${id}`, { isPrivate: false })

    // It gets a team that is just becoming private, as its only one.
    const moved = await createProject(olga, 'Moved', [eng.id])
    await share(olga, moved)
    assert.equal((await whileChanging([[makePrivate, [ops.id]]], () => olga.patch(`/projects/${moved}`, { teamIds: [ops.id] }))).status, 200)
    assert.equal(await isShared(moved), false)
    await olga.patch(`/teams/${ops.id}`, { isPrivate: false })

    // It is shared while its team becomes private.
    const shared = await createProject(olga, 'Shared', [ops.id])
    const refused = await whileChanging([[makePrivate, [ops.id]], [lockProject, [shared]]], () => olga.request('PUT', `/projects/${shared}/public`, { isPublic: true }))
    assert.equal(refused.status, 409)
    assert.equal(await isShared(shared), false)

    // An issue of a team that is just becoming private is put in one of no team, which stays as it is.
    const all = await createProject(olga, 'All', [])
    await share(olga, all)
    assert.equal((await whileChanging([[makePrivate, [eng.id]]], () => olga.patch(`/issues/${open.key}`, { projectId: all, confirmPublic: true }))).status, 200)
    assert.equal(await db.$count(projectTeams, eq(projectTeams.projectId, all)), 0)
    assert.equal((await read(all)).status, 200)
  })
})
