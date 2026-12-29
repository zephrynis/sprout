import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

type Event = { type: string; target: string | null; actor: { name: string } }

/** A workspace with a team and as many issues as asked for: ENG-1, ENG-2 and so on. */
async function setUp(count: number) {
  const owner = await signUpOwner()
  const team = await createTeam(owner.client)
  for (let number = 1; number <= count; number++) {
    await owner.client.post('/issues', { teamId: team.id, title: `Issue ${number}` })
  }
  return { ...owner, team }
}

const setParent = (client: Client, key: string, parentKey: string | null) => client.patch(`/issues/${key}`, { parentKey })

/** What the history of an issue says about its parent, oldest first. */
async function history(client: Client, key: string) {
  const { activity } = (await client.get(`/issues/${key}`)).body
  return (activity as Event[]).filter((event) => event.type.startsWith('parent_')).map((event) => [event.type, event.target])
}

describe('sub-issues', () => {
  test('a new issue can be a sub-issue, with properties of its own', async () => {
    const { client, session, team } = await setUp(1)
    const { id: parentId } = (await client.get('/issues/ENG-1')).body
    const design = await createTeam(client, 'Design', 'DES')
    const child = await client.post('/issues', {
      teamId: design.id,
      title: 'Child',
      status: 'in_progress',
      priority: 'high',
      assigneeId: session.user.id,
      parentKey: 'ENG-1',
    })
    assert.equal(child.status, 201)
    assert.equal(child.body.key, 'DES-1')
    assert.deepEqual(child.body.parent, { id: parentId, key: 'ENG-1', title: 'Issue 1', status: 'todo' })
    assert.equal(child.body.activity[0].type, 'created')
    assert.deepEqual(await history(client, 'DES-1'), [['parent_set', 'ENG-1']])

    const parent = (await client.get('/issues/ENG-1')).body
    assert.equal(parent.parent, null)
    assert.deepEqual(parent.subIssues, [
      {
        id: child.body.id,
        key: 'DES-1',
        title: 'Child',
        status: 'in_progress',
        statusName: 'In progress',
        priority: 'high',
        assignee: { id: session.user.id, name: session.user.name },
      },
    ])

    // A refused parent creates nothing, and uses up no number.
    assert.equal((await client.post('/issues', { teamId: team.id, title: 'x', parentKey: 'DES-1' })).status, 400)
    assert.equal((await client.post('/issues', { teamId: team.id, title: 'x', parentKey: 'ENG-9' })).status, 400)
    assert.equal((await client.post('/issues', { teamId: team.id, title: 'Next' })).body.key, 'ENG-2')
  })

  test('an existing issue can be attached, moved and detached, and its history says so', async () => {
    const { client } = await setUp(3)
    assert.equal((await setParent(client, 'ENG-3', 'ENG-1')).body.parent.key, 'ENG-1')
    // The same parent again is no change, and neither is a patch without one.
    await setParent(client, 'ENG-3', 'ENG-1')
    assert.equal((await client.patch('/issues/ENG-3', { title: 'Renamed' })).body.parent.key, 'ENG-1')
    assert.equal((await setParent(client, 'ENG-3', 'ENG-2')).body.parent.key, 'ENG-2')
    assert.deepEqual((await client.get('/issues/ENG-1')).body.subIssues, [])
    assert.equal((await setParent(client, 'ENG-3', null)).body.parent, null)
    await setParent(client, 'ENG-3', null)

    assert.deepEqual(await history(client, 'ENG-3'), [
      ['parent_set', 'ENG-1'],
      ['parent_set', 'ENG-2'],
      ['parent_removed', 'ENG-2'],
    ])
    assert.deepEqual(await history(client, 'ENG-1'), [])
  })

  test('there is only one level', async () => {
    const { client } = await setUp(4)
    await setParent(client, 'ENG-2', 'ENG-1')

    const underChild = await setParent(client, 'ENG-3', 'ENG-2')
    assert.equal(underChild.status, 400)
    assert.match(underChild.body.error.message, /ENG-2 is a sub-issue/)
    const parentUnder = await setParent(client, 'ENG-1', 'ENG-3')
    assert.equal(parentUnder.status, 400)
    assert.match(parentUnder.body.error.message, /has sub-issues/)
    assert.equal((await setParent(client, 'ENG-1', 'ENG-2')).status, 400)
    assert.equal((await setParent(client, 'ENG-4', 'ENG-4')).status, 400)
    assert.equal((await setParent(client, 'ENG-4', 'ENG-99')).status, 400)

    // Nothing else in a refused request is saved.
    assert.equal((await client.patch('/issues/ENG-3', { title: 'Changed', parentKey: 'ENG-2' })).status, 400)
    assert.equal((await client.get('/issues/ENG-3')).body.title, 'Issue 3')
  })

  test('changes at the same time cannot make a second level', async () => {
    const { client } = await setUp(3)
    for (let round = 0; round < 8; round++) {
      const answers = await Promise.all([
        setParent(client, 'ENG-1', 'ENG-2'),
        setParent(client, 'ENG-2', 'ENG-3'),
        setParent(client, 'ENG-3', 'ENG-1'),
      ])
      assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 400, 400])
      for (const key of ['ENG-1', 'ENG-2', 'ENG-3']) await setParent(client, key, null)
    }
  })

  test('progress counts sub-issues that are done, and the parent keeps its status', async () => {
    const { client } = await setUp(4)
    await setParent(client, 'ENG-2', 'ENG-1')
    await setParent(client, 'ENG-3', 'ENG-1')
    await client.patch('/issues/ENG-2', { status: 'done' })
    const progress = async () => {
      const { subIssueCount, subIssueDoneCount, status } = (await client.get('/issues/ENG-1')).body
      return [subIssueDoneCount, subIssueCount, status]
    }
    assert.deepEqual(await progress(), [1, 2, 'todo'])
    await client.patch('/issues/ENG-3', { status: 'done' })
    assert.deepEqual(await progress(), [2, 2, 'todo'])

    // Finishing the parent leaves its sub-issues alone too.
    await client.patch('/issues/ENG-3', { status: 'todo' })
    await client.patch('/issues/ENG-1', { status: 'done' })
    assert.equal((await client.get('/issues/ENG-3')).body.status, 'todo')
  })

  test('lists name the parent and the progress, and can be narrowed to one parent', async () => {
    const { client, team } = await setUp(3)
    await setParent(client, 'ENG-2', 'ENG-1')
    const list = (await client.get(`/issues?teamId=${team.id}`)).body
    assert.deepEqual(
      list.map((issue: any) => [issue.key, issue.parent?.key ?? null, issue.subIssueCount, issue.subIssueDoneCount]),
      [
        ['ENG-1', null, 1, 0],
        ['ENG-2', 'ENG-1', 0, 0],
        ['ENG-3', null, 0, 0],
      ],
    )
    const narrowed = (await client.get('/issues?parentKey=ENG-1')).body
    assert.deepEqual(narrowed.map((issue: any) => issue.key), ['ENG-2'])
    assert.equal((await client.get('/issues?parentKey=ENG-99')).status, 400)
  })

  test('deleting a parent keeps its sub-issues and removes their link', async () => {
    const { client: owner } = await setUp(3)
    const { client: member } = await signUpInvited(owner, 'Max')
    await setParent(owner, 'ENG-2', 'ENG-1')
    await setParent(owner, 'ENG-3', 'ENG-1')
    assert.equal((await member.delete('/issues/ENG-1')).status, 204)
    for (const key of ['ENG-2', 'ENG-3']) {
      const issue = (await owner.get(`/issues/${key}`)).body
      assert.equal(issue.parent, null)
      assert.deepEqual(await history(owner, key), [['parent_set', 'ENG-1'], ['parent_removed', 'ENG-1']])
      assert.equal(issue.activity.at(-1).actor.name, 'Max')
    }
    // They are free to go elsewhere, or to have sub-issues.
    assert.equal((await setParent(owner, 'ENG-3', 'ENG-2')).status, 200)
  })

  test('deleting a sub-issue takes it off its parent', async () => {
    const { client } = await setUp(2)
    await setParent(client, 'ENG-2', 'ENG-1')
    assert.equal((await client.delete('/issues/ENG-2')).status, 204)
    const parent = (await client.get('/issues/ENG-1')).body
    assert.deepEqual([parent.subIssues, parent.subIssueCount], [[], 0])
  })

  test('an issue of another workspace is as good as none, and its title is never shown', async () => {
    const { client: alice } = await setUp(2)
    await alice.patch('/issues/ENG-2', { title: 'Secret' })
    const { client: bob, team } = await setUp(1)

    const missing = await setParent(bob, 'ENG-1', 'ENG-99')
    const foreign = await setParent(bob, 'ENG-1', 'ENG-2')
    assert.equal(foreign.status, 400)
    assert.deepEqual(foreign.body, missing.body)
    const created = await bob.post('/issues', { teamId: team.id, title: 'x', parentKey: 'ENG-2' })
    assert.deepEqual([created.status, created.body], [400, missing.body])
    assert.deepEqual((await bob.get('/issues?parentKey=ENG-2')).body, missing.body)

    // The same key in both workspaces means the caller's own.
    await alice.post('/issues', { teamId: (await alice.get('/teams')).body[0].id, title: 'Third', parentKey: 'ENG-1' })
    assert.deepEqual((await bob.get('/issues/ENG-1')).body.subIssues, [])
    assert.deepEqual((await bob.get('/issues?parentKey=ENG-1')).body, [])
    assert.equal((await setParent(bob, 'ENG-3', null)).status, 404)
  })

  test('history names a parent by its key only', async () => {
    const { client } = await setUp(2)
    await client.patch('/issues/ENG-1', { title: 'Confidential' })
    await setParent(client, 'ENG-2', 'ENG-1')
    assert.doesNotMatch(JSON.stringify((await client.get('/issues/ENG-2')).body.activity), /Confidential/)
  })
})
