import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

describe('teams', () => {
  test('creating a team joins it and uses the ID you chose, upper-cased', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client, 'Engineering', 'eng')
    assert.equal(team.key, 'ENG')

    const teams = await client.get('/teams')
    assert.deepEqual(teams.body.map((entry: { key: string; joined: boolean }) => [entry.key, entry.joined]), [['ENG', true]])
  })

  test('a team ID must be unique in the workspace, whatever its case', async () => {
    const { client } = await signUpOwner()
    await createTeam(client, 'Engineering', 'ENG')
    const duplicate = await client.post('/teams', { name: 'Engagement', key: 'eng' })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.error.code, 'key_taken')

    // Another workspace is free to use the same ID.
    const { client: other } = await signUpOwner('Other', 'Elsewhere')
    assert.equal((await other.post('/teams', { name: 'Engineering', key: 'ENG' })).status, 201)
  })

  test('a team ID must be 2 to 10 letters and digits', async () => {
    const { client } = await signUpOwner()
    for (const key of ['', 'A', 'TOOLONGTEAMID', 'EN-G', 'EN G', 'ÉNG']) {
      assert.equal((await client.post('/teams', { name: 'Team', key })).status, 400, JSON.stringify(key))
    }
    assert.equal((await client.post('/teams', { name: 'Team' })).status, 400)
    assert.equal((await client.post('/teams', { name: 'Team', key: 'Web2' })).body.key, 'WEB2')
  })

  test('other members see a team as not joined until they join it', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const { client: member } = await signUpInvited(owner)

    assert.equal((await member.get('/teams')).body[0].joined, false)
    assert.equal((await member.post(`/teams/${team.id}/join`)).status, 200)
    assert.equal((await member.get('/teams')).body[0].joined, true)
  })

  test('leaving a team only ends your own membership, and keeps its issues, projects and assignments', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const { client: member, session } = await signUpInvited(owner)
    await member.post(`/teams/${team.id}/join`)
    const project = await member.post('/projects', { name: 'Launch', leadId: session.user.id, teamIds: [team.id] })
    assert.equal(project.status, 201)
    const issue = await member.post('/issues', {
      teamId: team.id,
      title: 'Mine',
      assigneeId: session.user.id,
      projectId: project.body.id,
    })
    assert.equal(issue.status, 201)
    const [issueBefore, projectBefore] = [await member.get('/issues/ENG-1'), await member.get(`/projects/${project.body.id}`)]
    assert.equal(issueBefore.body.assignee.id, session.user.id)

    const left = await member.post(`/teams/${team.id}/leave`)
    assert.equal(left.status, 200)
    assert.deepEqual(left.body, { ...team, joined: false })

    assert.equal((await member.get('/teams')).body[0].joined, false)
    assert.equal((await owner.get('/teams')).body[0].joined, true)
    assert.deepEqual((await member.get('/issues/ENG-1')).body, issueBefore.body)
    assert.deepEqual((await member.get(`/projects/${project.body.id}`)).body, projectBefore.body)
  })

  test('leaving one team leaves you in the others, and leaving twice is harmless', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    await createTeam(client, 'Design', 'DES')

    for (let time = 0; time < 2; time++) {
      assert.equal((await client.post(`/teams/${team.id}/leave`)).status, 200)
      const teams = await client.get('/teams')
      assert.deepEqual(teams.body.map((entry: { key: string; joined: boolean }) => [entry.key, entry.joined]), [['ENG', false], ['DES', true]])
    }
  })

  test('a team stays when its last member leaves, and can be joined again', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const { client: member } = await signUpInvited(owner)
    await owner.post('/issues', { teamId: team.id, title: 'Still here' })
    assert.equal((await owner.post(`/teams/${team.id}/leave`)).status, 200)

    assert.equal((await member.get('/issues/ENG-1')).status, 200)
    assert.equal((await member.post(`/teams/${team.id}/join`)).status, 200)
    assert.equal((await owner.post(`/teams/${team.id}/join`)).status, 200)
    assert.equal((await owner.get('/teams')).body[0].joined, true)
  })
})

describe('issues', () => {
  test('a description is not replaced if it is another one than expected', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    await client.post('/issues', { teamId: team.id, title: 'Shared', description: 'one' })
    assert.equal((await client.patch('/issues/ENG-1', { description: 'two', descriptionBefore: 'one' })).body.description, 'two')
    const late = await client.patch('/issues/ENG-1', { description: 'mine', descriptionBefore: 'one' })
    assert.deepEqual([late.status, late.body.error.code], [409, 'description_changed'])
    assert.equal((await client.patch('/issues/ENG-1', { title: 'Same' })).body.description, 'two')
  })

  test('issues get sequential keys per team and start with a "created" entry', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)

    const first = await client.post('/issues', { teamId: team.id, title: '  First  ' })
    const second = await client.post('/issues', { teamId: team.id, title: 'Second' })
    assert.equal(first.status, 201)
    assert.equal(first.body.key, 'ENG-1')
    assert.equal(first.body.title, 'First')
    assert.equal(first.body.status, 'todo')
    assert.equal(second.body.key, 'ENG-2')
    assert.deepEqual(first.body.activity.map((event: { type: string }) => event.type), ['created'])
  })

  test('issues created at the same time never share a key', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    const created = await Promise.all(
      Array.from({ length: 8 }, (_, index) => client.post('/issues', { teamId: team.id, title: `Issue ${index}` })),
    )
    const keys = created.map((response) => response.body.key)
    assert.equal(new Set(keys).size, 8)
  })

  test('the list can be narrowed to one team', async () => {
    const { client } = await signUpOwner()
    const engineering = await createTeam(client, 'Engineering')
    const design = await createTeam(client, 'Design', 'DES')
    await client.post('/issues', { teamId: engineering.id, title: 'A' })
    await client.post('/issues', { teamId: design.id, title: 'B' })

    assert.equal((await client.get('/issues')).body.length, 2)
    const filtered = await client.get(`/issues?teamId=${design.id}`)
    assert.deepEqual(filtered.body.map((issue: { key: string }) => issue.key), ['DES-1'])
    assert.equal((await client.get('/issues?teamId=nope')).status, 400)
  })

  test('updating properties changes the issue and records what changed', async () => {
    const { client, session } = await signUpOwner()
    const team = await createTeam(client)
    const [label] = (await client.get('/labels')).body
    const project = (await client.post('/projects', { name: 'Launch' })).body
    await client.post('/issues', { teamId: team.id, title: 'Draft' })

    const updated = await client.patch('/issues/ENG-1', {
      title: 'Final',
      status: 'in_progress',
      priority: 'high',
      assigneeId: session.user.id,
      projectId: project.id,
      deadline: '2027-01-31',
      labelIds: [label.id],
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.body.title, 'Final')
    assert.equal(updated.body.status, 'in_progress')
    assert.equal(updated.body.priority, 'high')
    assert.equal(updated.body.assignee.id, session.user.id)
    assert.equal(updated.body.project.name, 'Launch')
    assert.equal(updated.body.deadline, '2027-01-31')
    assert.deepEqual(updated.body.labels, [label])

    const recorded = updated.body.activity.map((event: { type: string }) => event.type).sort()
    assert.deepEqual(recorded, ['assigned', 'created', 'labeled', 'status_changed'])

    // Sending the same values again records nothing new.
    const again = await client.patch('/issues/ENG-1', { status: 'in_progress', labelIds: [label.id] })
    assert.equal(again.body.activity.length, 4)
  })

  test('updates are validated and unknown ids are rejected', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    await client.post('/issues', { teamId: team.id, title: 'Draft' })
    const missing = '00000000-0000-4000-8000-000000000000'

    assert.equal((await client.patch('/issues/ENG-1', { status: 'bogus' })).status, 400)
    assert.equal((await client.patch('/issues/ENG-1', { title: '   ' })).status, 400)
    assert.equal((await client.patch('/issues/ENG-1', { deadline: '31/01/2027' })).status, 400)
    assert.equal((await client.patch('/issues/ENG-1', { assigneeId: missing })).status, 400)
    assert.equal((await client.patch('/issues/ENG-1', { labelIds: [missing] })).status, 400)
    assert.equal((await client.patch('/issues/ENG-1', { projectId: missing })).status, 400)
    assert.equal((await client.patch('/issues/ENG-99', { title: 'x' })).status, 404)
    assert.equal((await client.post('/issues', { teamId: missing, title: 'x' })).status, 400)
  })

  test('deleting an issue removes it', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    await client.post('/issues', { teamId: team.id, title: 'Doomed' })

    assert.equal((await client.delete('/issues/ENG-1')).status, 204)
    assert.equal((await client.get('/issues/ENG-1')).status, 404)
    assert.equal((await client.delete('/issues/ENG-1')).status, 404)
    // Numbers are not reused.
    assert.equal((await client.post('/issues', { teamId: team.id, title: 'Next' })).body.key, 'ENG-2')
  })

  test('comments and one level of replies appear on the timeline', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    await client.post('/issues', { teamId: team.id, title: 'Discuss' })

    const commented = await client.post('/issues/ENG-1/comments', { body: 'First' })
    assert.equal(commented.status, 201)
    const comment = commented.body.activity.at(-1)
    assert.equal(comment.type, 'commented')
    assert.equal(comment.body, 'First')

    const replied = await client.post('/issues/ENG-1/comments', { body: 'Reply', parentId: comment.id })
    const reply = replied.body.activity.at(-1).replies[0]
    assert.equal(reply.body, 'Reply')
    // The reply is nested, not a timeline entry of its own.
    assert.equal(replied.body.activity.length, commented.body.activity.length)

    assert.equal((await client.post('/issues/ENG-1/comments', { body: 'x', parentId: reply.id })).status, 400)
    assert.equal((await client.post('/issues/ENG-1/comments', { body: '   ' })).status, 400)
  })

  test('labels and projects can be created once per name', async () => {
    const { client } = await signUpOwner()
    assert.equal((await client.post('/labels', { name: 'Urgent' })).status, 201)
    assert.equal((await client.post('/labels', { name: 'Urgent' })).status, 409)
    assert.equal((await client.post('/projects', { name: 'Launch' })).status, 201)
    assert.equal((await client.post('/projects', { name: 'Launch' })).status, 409)
    assert.equal((await client.post('/labels', { name: '  ' })).status, 400)
  })

  test('owners rename and delete labels, also those that issues have', async () => {
    const { client } = await signUpOwner()
    const { client: member } = await signUpInvited(client)
    const team = await createTeam(client)
    const { id } = (await member.post('/labels', { name: 'Urgent' })).body
    await client.post('/issues', { teamId: team.id, title: 'Labelled', labelIds: [id] })
    const labelsOfIssue = async () => (await client.get('/issues/ENG-1')).body.labels

    assert.equal((await member.patch(`/labels/${id}`, { name: 'Mine' })).status, 403)
    assert.equal((await member.post('/labels/delete', { ids: [id] })).status, 403)
    const { client: stranger } = await signUpOwner('Bob', 'Beta')
    assert.equal((await stranger.patch(`/labels/${id}`, { name: 'Mine' })).status, 404)
    assert.equal((await stranger.post('/labels/delete', { ids: [id] })).status, 204)

    assert.equal((await client.patch(`/labels/${id}`, { name: 'Bug' })).status, 409)
    assert.deepEqual((await client.patch(`/labels/${id}`, { name: ' Soon ' })).body, { id, name: 'Soon' })
    assert.deepEqual(await labelsOfIssue(), [{ id, name: 'Soon' }])
    assert.equal((await client.patch('/labels/soon', { name: 'Later' })).status, 404)

    const { id: other } = (await client.post('/labels', { name: 'Other' })).body
    const { id: kept } = (await client.post('/labels', { name: 'Kept' })).body
    await client.patch('/issues/ENG-1', { labelIds: [id, other, kept] })
    assert.equal((await client.post('/labels/delete', { ids: [id, other] })).status, 204)
    assert.deepEqual(await labelsOfIssue(), [{ id: kept, name: 'Kept' }])
    assert.equal((await client.post('/labels/delete', { ids: [id] })).status, 204)
    assert.equal((await client.post('/labels/delete', { ids: [] })).status, 400)
  })
})

describe('workspace isolation', () => {
  test('one workspace cannot see or change another workspace\'s data', async () => {
    const { client: alice, session } = await signUpOwner('Alice', 'Alpha')
    const team = await createTeam(alice)
    const [label] = (await alice.get('/labels')).body
    await alice.post('/issues', { teamId: team.id, title: 'Secret' })

    const { client: bob } = await signUpOwner('Bob', 'Beta')
    assert.deepEqual((await bob.get('/teams')).body, [])
    assert.deepEqual((await bob.get('/issues')).body, [])
    assert.deepEqual((await bob.get(`/issues?teamId=${team.id}`)).body, [])
    assert.equal((await bob.get('/issues/ENG-1')).status, 404)
    assert.equal((await bob.patch('/issues/ENG-1', { title: 'Hacked' })).status, 404)
    assert.equal((await bob.delete('/issues/ENG-1')).status, 404)
    assert.equal((await bob.post('/issues/ENG-1/comments', { body: 'hi' })).status, 404)
    assert.equal((await bob.post(`/teams/${team.id}/join`)).status, 404)
    assert.equal((await bob.post(`/teams/${team.id}/leave`)).status, 404)
    assert.equal((await bob.post('/issues', { teamId: team.id, title: 'x' })).status, 400)

    // Bob cannot attach Alice's people or labels to his own issues either.
    const bobTeam = await createTeam(bob)
    await bob.post('/issues', { teamId: bobTeam.id, title: 'Mine' })
    assert.equal((await bob.patch('/issues/ENG-1', { assigneeId: session.user.id })).status, 400)
    assert.equal((await bob.patch('/issues/ENG-1', { labelIds: [label.id] })).status, 400)

    assert.equal((await alice.get('/issues/ENG-1')).body.title, 'Secret')
  })
})
