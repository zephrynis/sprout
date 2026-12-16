import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

describe('projects', () => {
  test('a project has a description, status, lead and target date, and can be edited', async () => {
    const { client, session } = await signUpOwner('Olive')
    const created = await client.post('/projects', {
      name: ' Launch ',
      description: 'Ship it.',
      leadId: session.user.id,
      targetDate: '2030-06-01',
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.name, 'Launch')
    assert.equal(created.body.status, 'planned')
    assert.deepEqual(created.body.lead, { id: session.user.id, name: 'Olive' })
    assert.equal(created.body.targetDate, '2030-06-01')
    assert.equal(created.body.issueCount, 0)

    const updated = await client.patch(`/projects/${created.body.id}`, { status: 'in_progress', leadId: null })
    assert.equal(updated.body.status, 'in_progress')
    assert.equal(updated.body.lead, null)
    assert.equal(updated.body.description, 'Ship it.')
    assert.equal((await client.get(`/projects/${created.body.id}`)).body.status, 'in_progress')

    assert.equal((await client.patch(`/projects/${created.body.id}`, { status: 'nonsense' })).status, 400)
    assert.equal((await client.patch(`/projects/${created.body.id}`, { leadId: crypto.randomUUID() })).status, 400)
  })

  test('names are unique in a workspace, when creating and when renaming', async () => {
    const { client } = await signUpOwner()
    await client.post('/projects', { name: 'Alpha' })
    const beta = await client.post('/projects', { name: 'Beta' })
    assert.equal((await client.post('/projects', { name: 'Alpha' })).body.error.code, 'name_taken')
    assert.equal((await client.patch(`/projects/${beta.body.id}`, { name: 'Alpha' })).body.error.code, 'name_taken')
  })

  test('progress counts a project\'s issues, and can be narrowed to one team', async () => {
    const { client } = await signUpOwner()
    const eng = await createTeam(client, 'Engineering', 'ENG')
    const des = await createTeam(client, 'Design', 'DES')
    const launch = (await client.post('/projects', { name: 'Launch' })).body
    const other = (await client.post('/projects', { name: 'Other' })).body

    const first = await client.post('/issues', { teamId: eng.id, title: 'One', projectId: launch.id, deadline: '2030-01-01' })
    assert.equal(first.body.project.name, 'Launch')
    assert.equal(first.body.deadline, '2030-01-01')
    await client.post('/issues', { teamId: eng.id, title: 'Two', projectId: launch.id, status: 'done' })
    await client.post('/issues', { teamId: des.id, title: 'Three', projectId: launch.id })
    await client.post('/issues', { teamId: des.id, title: 'Loose' })

    const all = (await client.get('/projects')).body
    assert.deepEqual(
      all.map((project: any) => [project.name, project.issueCount, project.doneCount]),
      [['Launch', 3, 1], ['Other', 0, 0]],
    )
    // For a team: only projects it has work in, counting only its own issues.
    const forDesign = (await client.get(`/projects?teamId=${des.id}`)).body
    assert.deepEqual(forDesign.map((project: any) => [project.name, project.issueCount, project.doneCount]), [['Launch', 1, 0]])

    const inLaunch = (await client.get(`/issues?projectId=${launch.id}`)).body
    assert.deepEqual(inLaunch.map((issue: any) => issue.title), ['One', 'Two', 'Three'])
    assert.equal((await client.get(`/issues?projectId=${other.id}`)).body.length, 0)
    assert.equal((await client.post('/issues', { teamId: eng.id, title: 'Bad', projectId: crypto.randomUUID() })).status, 400)
  })

  test('a project shows under the teams it belongs to, before it has any issues', async () => {
    const { client } = await signUpOwner()
    const eng = await createTeam(client, 'Engineering', 'ENG')
    const des = await createTeam(client, 'Design', 'DES')
    const ops = await createTeam(client, 'Operations', 'OPS')

    const created = await client.post('/projects', { name: 'Fresh', teamIds: [eng.id] })
    assert.deepEqual(created.body.teams, [{ id: eng.id, name: 'Engineering', key: 'ENG' }])
    const namesFor = async (teamId: string) =>
      (await client.get(`/projects?teamId=${teamId}`)).body.map((project: any) => project.name)
    assert.deepEqual(await namesFor(eng.id), ['Fresh'])
    assert.deepEqual(await namesFor(des.id), [])

    // Adding one of another team's issues to it links that team as well.
    await client.post('/issues', { teamId: des.id, title: 'Mockups', projectId: created.body.id })
    assert.deepEqual(await namesFor(des.id), ['Fresh'])
    assert.equal((await client.get(`/projects/${created.body.id}`)).body.teams.length, 2)
    const moved = await client.post('/issues', { teamId: ops.id, title: 'Runbook' })
    await client.patch(`/issues/${moved.body.key}`, { projectId: created.body.id })
    assert.deepEqual(await namesFor(ops.id), ['Fresh'])

    // The set of teams can be replaced; a team with issues in it still lists the project.
    const narrowed = await client.patch(`/projects/${created.body.id}`, { teamIds: [eng.id] })
    assert.deepEqual(narrowed.body.teams.map((team: any) => team.key), ['ENG'])
    assert.deepEqual(await namesFor(des.id), ['Fresh'])

    assert.equal((await client.post('/projects', { name: 'Bad', teamIds: [crypto.randomUUID()] })).status, 400)
  })

  test('projects belong to their workspace', async () => {
    const { client: owner } = await signUpOwner()
    const { client: member } = await signUpInvited(owner)
    const { client: stranger, session } = await signUpOwner()
    const project = (await owner.post('/projects', { name: 'Private' })).body

    assert.equal((await member.get(`/projects/${project.id}`)).status, 200)
    assert.equal((await stranger.get(`/projects/${project.id}`)).status, 404)
    assert.equal((await stranger.patch(`/projects/${project.id}`, { name: 'Mine' })).status, 404)
    assert.deepEqual((await stranger.get('/projects')).body, [])
    // A lead has to be someone in the workspace.
    assert.equal((await owner.patch(`/projects/${project.id}`, { leadId: session.user.id })).status, 400)
  })
})
