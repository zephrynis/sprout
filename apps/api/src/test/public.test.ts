/** Public projects: who can publish one, what anyone can read then, and what stays inside the workspace. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { type Client, closeDatabase, createClient, createTeam, signUpInvited, signUpOwner } from './helpers.ts'
import { pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, cat, connectAccount, pullRow, reader, setUp, showRepository, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { agentRuns, instanceSettings } = await import('../db/schema.ts')
const { addComment } = await import('../issue-changes.ts')

let admin: Client

before(async () => {
  admin = (await signUpOwner('Admin')).client
})
after(closeDatabase)
beforeEach(() => allow(true))

async function allow(allowPublicProjects: boolean) {
  const { status, body } = await admin.patch('/admin/settings', { allowPublicProjects })
  assert.deepEqual([status, body.allowPublicProjects], [200, allowPublicProjects])
}

const setPublic = (client: Client, projectId: string, isPublic = true) => client.request('PUT', `/projects/${projectId}/public`, { isPublic })
const readPublic = (path: string) => createClient().get(`/public/projects/${path}`)
const publicSince = async (client: Client, projectId: string) => (await client.get(`/projects/${projectId}`)).body.publicSince

async function createProject(client: Client, name: string, { isPublic = false, ...input }: { isPublic?: boolean; [field: string]: unknown } = {}) {
  const created = await client.post('/projects', { name, ...input })
  assert.equal(created.status, 201)
  if (isPublic) assert.equal((await setPublic(client, created.body.id)).status, 200)
  return created.body.id as string
}

async function createIssue(client: Client, input: { teamId: string; title: string; [field: string]: unknown }) {
  const created = await client.post('/issues', input)
  assert.equal(created.status, 201)
  return created.body as { id: string; key: string }
}

/** The same person, but through an API token instead of a browser session. */
async function withToken(client: Client) {
  const { body } = await client.post('/tokens', { name: 'Script' })
  return (method: string, path: string, input?: unknown) => createClient().request(method, path, input, { Authorization: `Bearer ${body.token}` })
}

describe('what cannot be read', () => {
  test('a private project, an unknown one and a switched-off instance answer the same', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const shared = await createProject(owner, 'Shared', { isPublic: true })
    const hidden = await createProject(owner, 'Hidden')
    const { key } = await createIssue(owner, { teamId: team.id, title: 'Shared', projectId: shared })
    const { key: hiddenKey } = await createIssue(owner, { teamId: team.id, title: 'Hidden', projectId: hidden })
    const unknown = randomUUID()

    const expected = await readPublic(unknown)
    assert.deepEqual([expected.status, expected.body.error.code], [404, 'not_found'])
    for (const path of [hidden, 'nonsense', `${hidden}/issues/${hiddenKey}`, `${unknown}/issues/${key}`]) {
      assert.deepEqual(await readPublic(path), expected, path)
    }
    assert.deepEqual(await owner.get(`/public/projects/${hidden}`), expected, 'being signed in makes no difference')

    for (const path of [shared, `${shared}/issues/${key}`]) assert.equal((await readPublic(path)).status, 200, path)
    // Not through the administrator's page, which would also make the project private.
    await db.update(instanceSettings).set({ allowPublicProjects: false })
    assert.ok(await publicSince(owner, shared))
    for (const path of [shared, `${shared}/issues/${key}`]) assert.deepEqual(await readPublic(path), expected, path)
  })

  test('issues outside the project are not found through it', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const shared = await createProject(owner, 'Shared', { isPublic: true })
    const other = await createProject(owner, 'Also shared', { isPublic: true })
    const hidden = await createProject(owner, 'Hidden')
    const inside = await createIssue(owner, { teamId: team.id, title: 'Inside', projectId: shared })
    const outside = [
      await createIssue(owner, { teamId: team.id, title: 'Loose' }),
      await createIssue(owner, { teamId: team.id, title: 'Hidden', projectId: hidden }),
      await createIssue(owner, { teamId: team.id, title: 'Elsewhere', projectId: other }),
    ]
    const { client: stranger } = await signUpOwner()
    const foreign = await createTeam(stranger, 'Foreign', 'FOR')
    outside.push(await createIssue(stranger, { teamId: foreign.id, title: 'Foreign' }))

    const expected = await readPublic(`${shared}/issues/ENG-999`)
    assert.deepEqual([expected.status, expected.body.error.code], [404, 'not_found'])
    for (const { key } of outside) assert.deepEqual(await readPublic(`${shared}/issues/${key}`), expected, key)
    assert.deepEqual((await readPublic(shared)).body.issues.map((issue: any) => issue.key), [inside.key])
  })
})

test('answers name people, without their emails or ids, and only say that an agent wrote something', async () => {
  const { client: owner, email, session } = await signUpOwner('Olive', 'Orchard')
  const { client: member, email: memberEmail, session: memberSession } = await signUpInvited(owner, 'Mem')
  const [ownerId, memberId, workspaceId] = [session.user.id, memberSession.user.id, session.workspace.id]
  const team = await createTeam(owner)
  const project = await createProject(owner, 'Launch', { leadId: ownerId, teamIds: [team.id], isPublic: true })
  const issue = await createIssue(owner, { teamId: team.id, title: 'One', projectId: project, assigneeId: memberId })
  const { body: upload } = await member.post(`/issues/${issue.key}/attachments`, { name: 'a.png', size: 5 })
  const commented = await member.post(`/issues/${issue.key}/comments`, { body: 'Question', attachmentIds: [upload.id] })
  const question = commented.body.activity.at(-1).id
  await owner.post(`/issues/${issue.key}/comments`, { body: 'Answer', parentId: question })
  const username = `mem${Date.now()}`
  await member.patch('/account', { username })
  for (const description of [`Ask @${username}`, 'Ask']) await owner.patch(`/issues/${issue.key}`, { description })

  const [run] = await db
    .insert(agentRuns)
    .values({ workspaceId, issueId: issue.id, issueKey: issue.key, starterId: ownerId, state: 'done', input: 'Work', branchPrefix: 'sprout/one', requestId: randomUUID() })
    .returning({ id: agentRuns.id })
  const row = { id: issue.id, workspaceId, assigneeId: memberId, createdById: ownerId }
  const byAgent = () => ({ userId: ownerId, agent: { runId: run.id, requestId: randomUUID() } })
  await db.transaction((tx) => addComment(tx, row, { body: 'Agent answer', parent: { id: question, actorId: memberId } }, byAgent()))
  await db.transaction((tx) => addComment(tx, row, { body: 'Agent comment', parent: null }, byAgent()))
  assert.equal((await member.get(`/issues/${issue.key}`)).body.activity.at(-1).agentRunId, run.id)

  const page = (await readPublic(project)).body
  assert.deepEqual([page.workspace, page.project.lead, page.issues[0].assignee], [{ name: 'Orchard' }, { name: 'Olive' }, { name: 'Mem' }])

  const detail = (await readPublic(`${project}/issues/${issue.key}`)).body
  assert.deepEqual(detail.issue.assignee, { name: 'Mem' })
  const comments = detail.issue.activity.filter(({ type }: any) => type === 'commented')
  const brief = ({ body, actor, isAgent }: any) => ({ body, actor, isAgent })
  assert.deepEqual(comments.map(brief), [
    { body: 'Question', actor: { name: 'Mem' }, isAgent: false },
    { body: 'Agent comment', actor: { name: 'Olive' }, isAgent: true },
  ])
  assert.deepEqual(comments[0].attachments, [{ name: 'a.png', size: 5 }])
  assert.deepEqual(comments[0].replies.map(brief), [
    { body: 'Answer', actor: { name: 'Olive' }, isAgent: false },
    { body: 'Agent answer', actor: { name: 'Olive' }, isAgent: true },
  ])

  for (const answer of [page, detail]) {
    const text = JSON.stringify(answer)
    for (const secret of [email, memberEmail, username, ownerId, memberId, workspaceId, run.id, 'agentRunId', 'email', 'publishedBy']) {
      assert.ok(!text.includes(secret), `${secret} in ${text}`)
    }
  }
})

describe('publishing', () => {
  test('takes an owner in a browser, while the setting is on', async () => {
    const { client: owner } = await signUpOwner()
    const { client: member } = await signUpInvited(owner)
    const { client: stranger } = await signUpOwner()
    const token = await withToken(owner)
    const project = await createProject(owner, 'Launch')
    const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error.code]

    assert.deepEqual(refusal(await setPublic(member, project)), [403, 'forbidden'])
    assert.deepEqual(refusal(await token('PUT', `/projects/${project}/public`, { isPublic: true })), [403, 'forbidden'])
    assert.deepEqual(refusal(await setPublic(stranger, project)), [404, 'not_found'])
    assert.equal((await setPublic(createClient(), project)).status, 401)
    await allow(false)
    assert.deepEqual(refusal(await setPublic(owner, project)), [403, 'public_projects_off'])
    assert.equal(await publicSince(owner, project), null)

    await allow(true)
    const published = await setPublic(owner, project)
    assert.equal(published.status, 200)
    assert.ok(published.body.publicSince)
    assert.equal((await readPublic(project)).status, 200)

    // The same goes for taking it back.
    assert.equal((await setPublic(member, project, false)).status, 403)
    assert.equal((await token('PUT', `/projects/${project}/public`, { isPublic: false })).status, 403)
    assert.equal((await readPublic(project)).status, 200)
    assert.equal((await setPublic(owner, project, false)).body.publicSince, null)
    assert.equal((await readPublic(project)).status, 404)
  })

  test('is not possible before an administrator has changed any setting', async () => {
    const { client: owner } = await signUpOwner()
    const project = await createProject(owner, 'Launch')
    await db.delete(instanceSettings)
    assert.equal((await setPublic(owner, project)).body.error.code, 'public_projects_off')
    assert.equal((await readPublic(project)).status, 404)
  })

  test('turning the setting off and on again leaves every project private', async () => {
    const owners = [(await signUpOwner()).client, (await signUpOwner()).client]
    const shared = await Promise.all(owners.map(async (owner) => ({ owner, id: await createProject(owner, 'Launch', { isPublic: true }) })))

    await admin.patch('/admin/settings', { allowSignUp: true })
    for (const { id } of shared) assert.equal((await readPublic(id)).status, 200, 'another setting changes nothing')

    await allow(false)
    await allow(true)
    for (const { owner, id } of shared) {
      assert.equal(await publicSince(owner, id), null)
      assert.equal((await readPublic(id)).status, 404)
    }
    assert.equal((await setPublic(shared[0].owner, shared[0].id)).status, 200)
    assert.deepEqual(await Promise.all(shared.map(async ({ id }) => (await readPublic(id)).status)), [200, 404])
  })
})

test('moving an issue into a public project takes a person who confirms it', async () => {
  const { client: owner } = await signUpOwner()
  const { client: member } = await signUpInvited(owner)
  const token = await withToken(owner)
  const team = await createTeam(owner)
  const shared = await createProject(owner, 'Shared', { isPublic: true })
  const hidden = await createProject(owner, 'Hidden')
  const { key } = await createIssue(owner, { teamId: team.id, title: 'One' })

  const attempts = [
    { send: member.request, confirm: {}, refusal: [409, 'confirm_public'] },
    { send: member.request, confirm: { confirmPublic: false }, refusal: [409, 'confirm_public'] },
    { send: token, confirm: {}, refusal: [403, 'forbidden'] },
    { send: token, confirm: { confirmPublic: true }, refusal: [403, 'forbidden'] },
  ]
  for (const { send, confirm, refusal } of attempts) {
    const { status, body } = await send('PATCH', `/issues/${key}`, { projectId: shared, title: 'Changed', ...confirm })
    assert.deepEqual([status, body.error.code], refusal)
  }
  const { title, project } = (await owner.get(`/issues/${key}`)).body
  assert.deepEqual([title, project], ['One', null], 'nothing of a refused change is kept')
  assert.equal((await readPublic(`${shared}/issues/${key}`)).status, 404)

  assert.equal((await token('PATCH', `/issues/${key}`, { projectId: hidden })).status, 200, 'a private project asks for nothing')
  assert.equal((await member.patch(`/issues/${key}`, { projectId: shared, confirmPublic: true })).status, 200)
  assert.equal((await readPublic(`${shared}/issues/${key}`)).status, 200)
  assert.equal((await token('PATCH', `/issues/${key}`, { projectId: shared, title: 'Two' })).status, 200, 'it is public already')
})

describe('sub-issues', () => {
  test('neither the parent nor the sub-issues of a public issue are shown, wherever they are', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const secret = await createTeam(owner, 'Secret', 'SEC')
    const shared = await createProject(owner, 'Shared', { isPublic: true })
    const parent = await createIssue(owner, { teamId: secret.id, title: 'Hidden parent' })
    const former = await createIssue(owner, { teamId: secret.id, title: 'Former parent' })
    const child = await createIssue(owner, { teamId: team.id, title: 'Public child', projectId: shared, parentKey: former.key })
    assert.equal((await owner.patch(`/issues/${child.key}`, { parentKey: null })).status, 200)
    assert.equal((await owner.patch(`/issues/${child.key}`, { parentKey: parent.key })).status, 200)
    const top = await createIssue(owner, { teamId: team.id, title: 'Public parent', projectId: shared })
    const below = await createIssue(owner, { teamId: secret.id, title: 'Hidden child', parentKey: top.key })
    // Deleting a parent also leaves its key in the history of its sub-issues.
    const orphan = await createIssue(owner, { teamId: team.id, title: 'Public orphan', projectId: shared, parentKey: former.key })
    assert.equal((await owner.delete(`/issues/${former.key}`)).status, 204)

    const paths = [shared, ...[child, top, orphan].map(({ key }) => `${shared}/issues/${key}`)]
    for (const path of paths) {
      const { status, body } = await readPublic(path)
      assert.equal(status, 200)
      const text = JSON.stringify(body)
      for (const hidden of ['SEC-', 'Hidden', 'Former', 'parent_', 'parentId', 'parentKey', 'subIssue', parent.id, below.id]) {
        assert.ok(!text.includes(hidden), `${hidden} in ${text}`)
      }
    }
    for (const { key } of [parent, below]) assert.equal((await readPublic(`${shared}/issues/${key}`)).status, 404)
    assert.equal((await readPublic(`${shared}/issues/${child.id}`)).status, 404, 'only keys count here')
    // The workspace still sees all of it.
    assert.equal((await owner.get(`/issues/${child.key}`)).body.parent.key, parent.key)
  })

  test('a parent in a public project publishes nothing, and moving there along with a new parent has to be confirmed', async () => {
    const { client: owner } = await signUpOwner()
    const token = await withToken(owner)
    const team = await createTeam(owner)
    const shared = await createProject(owner, 'Shared', { isPublic: true })
    const parent = await createIssue(owner, { teamId: team.id, title: 'Parent', projectId: shared })
    const created = await createIssue(owner, { teamId: team.id, title: 'New', parentKey: parent.key })
    const attached = await createIssue(owner, { teamId: team.id, title: 'Attached' })
    const isPublic = async (key: string) => (await readPublic(`${shared}/issues/${key}`)).status === 200

    assert.equal((await token('PATCH', `/issues/${attached.key}`, { parentKey: parent.key })).status, 200)
    for (const { key } of [created, attached]) assert.equal(await isPublic(key), false)

    assert.equal((await owner.patch(`/issues/${attached.key}`, { parentKey: null })).status, 200)
    const both = { parentKey: parent.key, projectId: shared }
    const refused = await owner.patch(`/issues/${attached.key}`, both)
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'confirm_public'])
    assert.equal((await token('PATCH', `/issues/${attached.key}`, { ...both, confirmPublic: true })).status, 403)
    const { parent: unchanged, project } = (await owner.get(`/issues/${attached.key}`)).body
    assert.deepEqual([unchanged, project], [null, null])

    assert.equal((await owner.patch(`/issues/${attached.key}`, { ...both, confirmPublic: true })).status, 200)
    assert.deepEqual([await isPublic(attached.key), await isPublic(created.key)], [true, false])
  })
})

describe('relations', () => {
  test('what a public issue has to do with others is not shown, also not in its history', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const secret = await createTeam(owner, 'Secret', 'SEC')
    const shared = await createProject(owner, 'Shared', { isPublic: true })
    const shown = await createIssue(owner, { teamId: team.id, title: 'Public', projectId: shared })
    for (const type of ['blocked_by', 'blocking', 'related']) {
      const hidden = await createIssue(owner, { teamId: secret.id, title: 'Hidden' })
      assert.equal((await owner.request('PUT', `/issues/${shown.key}/relations/${hidden.key}`, { type })).status, 200)
      if (type === 'related') assert.equal((await owner.delete(`/issues/${hidden.key}`)).status, 204)
    }
    for (const path of [shared, `${shared}/issues/${shown.key}`]) {
      const { status, body } = await readPublic(path)
      assert.equal(status, 200)
      const text = JSON.stringify(body)
      for (const hidden of ['SEC-', 'Hidden', 'block', 'related']) assert.ok(!text.includes(hidden), `${hidden} in ${text}`)
    }
  })
})

describe('pull requests', () => {
  let setup: Setup

  before(async () => {
    setup = await setUp('github', admin, { show: false })
    setup.host.state.repos[0].private = false
  })
  after(() => setup.host.stop())

  test('those of private repositories, and unmerged ones by outsiders that only mention the issue, are left out', async () => {
    const { host, owner } = setup
    await showRepository(setup)
    const both = await owner.request('PUT', `/connections/${setup.connectionId}/repositories`, { repositoryIds: ['1', '2'] })
    const inPrivate: Setup = { ...setup, repositoryId: both.body.find(({ name }: any) => name === 'acme/api').id }

    await connectAccount(setup, (await addMember(setup, 'Ada')).client, ada)
    // Known to Sprout, but not to this workspace.
    await connectAccount(setup, (await signUpOwner('Cat')).client, cat)

    const team = await createTeam(owner)
    const project = await createProject(owner, 'Launch', { isPublic: true })
    const { key } = await createIssue(owner, { teamId: team.id, title: 'One', projectId: project })
    const mention = { repoId: 1, title: `Fix ${key}` }
    const merged = { state: 'closed', merged: true, endedBy: ada } as const
    host.state.pulls.push(
      pull({ ...mention, number: 1, author: ada }),
      pull({ ...mention, number: 2, author: reader }),
      pull({ ...mention, number: 3, author: ben, ...merged }),
      pull({ ...mention, number: 4, author: ben }),
      pull({ ...mention, number: 5, author: ben, state: 'closed' }),
      pull({ ...mention, number: 6, author: cat }),
      pull({ ...mention, number: 7, author: ben }),
      pull({ ...mention, number: 8, author: ada, repoId: 2 }),
      pull({ ...mention, number: 9, author: ada, repoId: 2, ...merged }),
    )
    await sync(setup)
    await sync(inPrivate)
    for (const [shown, number] of [[setup, 7], [inPrivate, 8]] as const) {
      const linked = await owner.request('PUT', `/pull-requests/${(await pullRow(shown, number)).id}/issues/${key}`)
      assert.equal(linked.status, 200)
    }

    const numbers = (pullRequests: any[]) => pullRequests.map(({ number }) => number).sort()
    assert.deepEqual(numbers((await owner.get(`/issues/${key}`)).body.pullRequests), [1, 2, 3, 4, 5, 6, 7, 8, 9])
    const { pullRequests } = (await readPublic(`${project}/issues/${key}`)).body.issue
    // By a member, by the workspace's own account, merged, and linked by hand.
    assert.deepEqual(numbers(pullRequests), [1, 2, 3, 7])
    assert.ok(!JSON.stringify(pullRequests).includes('acme/api'))
  })
})
