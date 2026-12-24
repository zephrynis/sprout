/** Turning agents on for a workspace, keeping them out of repositories, and what the tables for runs hold on to. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type Client, closeDatabase, createClient, createTeam, signUpOwner } from './helpers.ts'
import { type Setup, addMember, setUp, showRepository } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { agentRunBranches, agentRunRepositories, agentRuns, repositories } = await import('../db/schema.ts')

let setup: Setup
let owner: Client
let member: Client
let outsider: Client

before(async () => {
  const admin = (await signUpOwner('Admin')).client
  setup = await setUp('github', admin)
  owner = setup.owner
  member = (await addMember(setup, 'Mem')).client
  outsider = (await signUpOwner('Outsider')).client
})
after(async () => {
  await setup.host.stop()
  await closeDatabase()
})

const exclude = (client: Client, repositoryId: string) => client.post('/agents/excluded-repositories', { repositoryId })
/** What owners choose, without what follows from the installation and the workspace's repositories. */
const chosen = async (client: Client) => {
  const { enabled, allowPrivateToPublic, allowWorkflowChanges, excludedRepositories } = (await client.get('/agents/settings')).body
  return { enabled, allowPrivateToPublic, allowWorkflowChanges, excludedRepositories }
}
const untouched = { enabled: false, allowPrivateToPublic: false, allowWorkflowChanges: false, excludedRepositories: [] }

test('agents are off until an owner turns them on, for that workspace only', async () => {
  assert.deepEqual(await chosen(owner), untouched)
  assert.equal((await owner.patch('/agents/settings', {})).status, 400)
  assert.equal((await owner.patch('/agents/settings', { enabled: true })).body.enabled, true)
  assert.equal((await owner.get('/agents/settings')).body.enabled, true)
  assert.equal((await outsider.get('/agents/settings')).body.enabled, false)
  assert.equal((await owner.patch('/agents/settings', { enabled: false })).body.enabled, false)
})

test('the two risky switches are off, and each changes alone', async () => {
  const changed = (await owner.patch('/agents/settings', { allowWorkflowChanges: true })).body
  assert.deepEqual([changed.enabled, changed.allowPrivateToPublic, changed.allowWorkflowChanges], [false, false, true])
  const both = (await owner.patch('/agents/settings', { allowPrivateToPublic: true })).body
  assert.deepEqual([both.allowPrivateToPublic, both.allowWorkflowChanges], [true, true])
  await owner.patch('/agents/settings', { allowPrivateToPublic: false, allowWorkflowChanges: false })
  assert.deepEqual(await chosen(owner), untouched)
})

test('says why agents cannot use a repository that is connected with a pasted token', async () => {
  const { repositories: shown, isInstalled } = (await owner.get('/agents/settings')).body
  assert.equal(isInstalled, false)
  assert.deepEqual(shown.map(({ name }: { name: string }) => name), ['acme/website'])
  assert.match(shown[0].problem, /installed GitHub App/)
  assert.deepEqual((await owner.get('/agents/protection')).body, {})
})

test('members, API tokens and signed-out visitors are refused', async () => {
  const { token } = (await owner.post('/tokens', { name: 'script' })).body
  const attempts: [string, string, unknown?][] = [
    ['GET', '/agents/settings'],
    ['GET', '/agents/protection'],
    ['PATCH', '/agents/settings', { enabled: true }],
    ['POST', '/agents/excluded-repositories', { repositoryId: setup.repositoryId }],
    ['DELETE', `/agents/excluded-repositories/${randomUUID()}`],
  ]
  for (const [method, path, body] of attempts) {
    assert.equal((await member.request(method, path, body)).status, 403, `${method} as a member`)
    assert.equal((await createClient().request(method, path, body, { Authorization: `Bearer ${token}` })).status, 403, `${method} with a token`)
    assert.equal((await createClient().request(method, path, body)).status, 401, `${method} signed out`)
  }
  assert.deepEqual(await chosen(owner), untouched)
})

test('an exclusion belongs to one workspace, and outlasts hiding the repository', async () => {
  assert.equal((await exclude(outsider, setup.repositoryId)).status, 404)
  assert.equal((await exclude(owner, setup.repositoryId)).status, 200)
  const again = await exclude(owner, setup.repositoryId)
  assert.equal(again.body.excludedRepositories.length, 1)
  const [excluded] = again.body.excludedRepositories
  assert.equal(excluded.repositoryId, setup.repositoryId)
  assert.equal(excluded.name, 'acme/website')
  assert.equal(excluded.excludedBy, 'Olga Owner')

  const hidden = await owner.request('PUT', `/connections/${setup.connectionId}/repositories`, { repositoryIds: [] })
  assert.equal(hidden.status, 200)
  assert.equal((await owner.get('/agents/settings')).body.excludedRepositories[0].repositoryId, null)
  await showRepository(setup)
  const [shownAgain] = (await owner.get('/agents/settings')).body.excludedRepositories
  assert.deepEqual([shownAgain.id, shownAgain.repositoryId], [excluded.id, setup.repositoryId])

  assert.equal((await outsider.delete(`/agents/excluded-repositories/${excluded.id}`)).status, 404)
  assert.equal((await owner.delete('/agents/excluded-repositories/nonsense')).status, 404)
  assert.equal((await owner.delete(`/agents/excluded-repositories/${excluded.id}`)).status, 204)
  assert.deepEqual((await owner.get('/agents/settings')).body.excludedRepositories, [])
})

test('a run can hold several repositories and branches, and outlives its issue and repositories', async () => {
  const team = await createTeam(owner)
  const issue = (await owner.post('/issues', { teamId: team.id, title: 'Work' })).body
  const [repository] = await db.select().from(repositories).where(eq(repositories.id, setup.repositoryId))
  const values = () => ({
    workspaceId: repository.workspaceId, issueId: issue.id as string, issueKey: 'ENG-1', starterId: setup.ownerId,
    input: 'Do it', branchPrefix: 'sprout/eng-1-k3f9', requestId: randomUUID(),
  })
  const [run] = await db.insert(agentRuns).values(values()).returning()
  // Two runs may not own the same branches at once.
  await assert.rejects(db.insert(agentRuns).values(values()))

  const opened = { runId: run.id, integrationId: setup.integrationId, access: 'write', visibility: 'private', baseBranch: 'main' }
  const [website] = await db
    .insert(agentRunRepositories)
    .values([
      { ...opened, repositoryId: repository.id, hostId: '1', name: 'acme/website' },
      { ...opened, hostId: '2', name: 'acme/api' },
    ])
    .returning()
  const [bottom] = await db.insert(agentRunBranches).values({ runRepositoryId: website.id, name: `${run.branchPrefix}/1-schema` }).returning()
  await db.insert(agentRunBranches).values({ runRepositoryId: website.id, name: `${run.branchPrefix}/2-api`, parentId: bottom.id })

  assert.equal((await owner.delete('/issues/ENG-1')).status, 204)
  await db.delete(repositories).where(eq(repositories.id, repository.id))
  const [kept] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id))
  assert.deepEqual([kept.issueId, kept.issueKey], [null, 'ENG-1'])
  assert.equal(await db.$count(agentRunRepositories, eq(agentRunRepositories.runId, run.id)), 2)
  assert.equal(await db.$count(agentRunBranches, eq(agentRunBranches.runRepositoryId, website.id)), 2)

  // Once it has ended, another run may take the branches over.
  await db.update(agentRuns).set({ state: 'done' }).where(eq(agentRuns.id, run.id))
  await db.insert(agentRuns).values({ ...values(), issueId: null })
})
