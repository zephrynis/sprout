/** Ids of issues: naming one by its id instead of its key, and ids that the client makes. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'
import { pull } from './pull-request-host.ts'
import { ada, pullRow, setUp as setUpHost, sync } from './pull-request-setup.ts'

let admin: Client

before(async () => {
  admin = (await signUpOwner('Admin')).client
})
after(closeDatabase)

/** A workspace with a team and as many issues as asked for: ENG-1, ENG-2 and so on. */
async function setUp(count = 0) {
  const owner = await signUpOwner()
  const team = await createTeam(owner.client)
  const ids: string[] = []
  for (let number = 1; number <= count; number++) {
    ids.push((await owner.client.post('/issues', { teamId: team.id, title: `Issue ${number}` })).body.id)
  }
  return { ...owner, team, ids }
}

const keysOf = (issues: { key: string }[]) => issues.map(({ key }) => key)
const typesOf = (issue: { activity: { type: string }[] }) => issue.activity.map(({ type }) => type)
const statusesOf = (answers: { status: number }[]) => answers.map(({ status }) => status).sort()
const nextKey = async (client: Client, teamId: string) => (await client.post('/issues', { teamId, title: 'Next' })).body.key

describe('an issue named by its id', () => {
  test('can be read, changed, commented on and deleted', async () => {
    const { client, ids: [id] } = await setUp(1)
    const byKey = await client.get('/issues/ENG-1')
    assert.deepEqual(await client.get(`/issues/${id}`), byKey)
    assert.deepEqual(await client.get(`/issues/${id.toUpperCase()}`), byKey)

    const changed = await client.patch(`/issues/${id}`, { title: 'Renamed' })
    assert.deepEqual([changed.status, changed.body.key, changed.body.title], [200, 'ENG-1', 'Renamed'])
    const commented = await client.post(`/issues/${id}/comments`, { body: 'Hello' })
    assert.deepEqual([commented.status, typesOf(commented.body)], [201, ['created', 'commented']])

    const { body: upload } = await client.post(`/issues/${id}/attachments`, { name: 'a.txt', size: 1 })
    const sent = await client.request('PUT', upload.uploadUrl.replace('/api', ''), new File(['a'], 'a.txt'), { 'Content-Type': 'application/octet-stream' })
    assert.equal(sent.status, 204)
    const withFile = await client.post(`/issues/${id}/comments`, { body: '', attachmentIds: [upload.id] })
    assert.equal(withFile.body.activity.at(-1).attachments[0].url, `/api/issues/ENG-1/attachments/${upload.id}`)
    assert.equal((await client.get(`/issues/${id}/attachments/${upload.id}`)).status, 200)

    assert.equal((await client.delete(`/issues/${id}`)).status, 204)
    assert.equal((await client.get('/issues/ENG-1')).status, 404)
    assert.equal((await client.delete(`/issues/${id}`)).status, 404)
  })

  test('can be a parent, and history still has its key', async () => {
    const { client, team, ids: [first, second] } = await setUp(2)
    const child = (await client.post('/issues', { teamId: team.id, title: 'Child', parentKey: first })).body
    assert.deepEqual(child.parent, { id: first, key: 'ENG-1', title: 'Issue 1', status: 'todo' })
    assert.deepEqual(keysOf((await client.get(`/issues?parentKey=${first}`)).body), ['ENG-3'])
    assert.deepEqual((await client.get('/issues/ENG-1')).body.subIssues.map(({ id, key }: any) => [id, key]), [[child.id, 'ENG-3']])

    const moved = (await client.patch(`/issues/${child.id}`, { parentKey: second })).body
    assert.equal(moved.parent.key, 'ENG-2')
    assert.deepEqual(moved.activity.slice(1).map(({ type, target }: any) => [type, target]), [['parent_set', 'ENG-1'], ['parent_set', 'ENG-2']])
    const own = await client.patch('/issues/ENG-1', { parentKey: first })
    assert.match(own.body.error.message, /its own parent/)
  })

  test('is as good as none if it is in another workspace', async () => {
    const { ids: [foreign] } = await setUp(1)
    const { client, team } = await setUp(1)
    const attempts: ((id: string) => ReturnType<Client['get']>)[] = [
      (id) => client.get(`/issues/${id}`),
      (id) => client.patch(`/issues/${id}`, { title: 'x' }),
      (id) => client.delete(`/issues/${id}`),
      (id) => client.post(`/issues/${id}/comments`, { body: 'x' }),
      (id) => client.get(`/issues?parentKey=${id}`),
      (id) => client.post('/issues', { teamId: team.id, title: 'x', parentKey: id }),
      (id) => client.patch('/issues/ENG-1', { parentKey: id }),
    ]
    for (const attempt of attempts) {
      const refused = await attempt(foreign)
      assert.ok(refused.status === 404 || refused.status === 400, `${refused.status}`)
      assert.deepEqual(refused, await attempt(randomUUID()))
    }
  })

  test('can be asked about for agents', async () => {
    const { client, ids: [id] } = await setUp(1)
    const byKey = await client.get('/agents/runs?issueKey=ENG-1')
    assert.equal(byKey.status, 200)
    assert.deepEqual(await client.get(`/agents/runs?issueKey=${id}`), byKey)
    assert.equal((await client.get(`/agents/runs?issueKey=${randomUUID()}`)).status, 404)
  })

  test('can be linked to a pull request and unlinked', async () => {
    const setup = await setUpHost('github', admin)
    try {
      const { owner, host } = setup
      const team = await createTeam(owner)
      const { id } = (await owner.post('/issues', { teamId: team.id, title: 'One' })).body
      host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada, title: 'Unrelated' }))
      await sync(setup)
      const path = `/pull-requests/${(await pullRow(setup, 1)).id}`
      for (const name of [id, id.toUpperCase(), 'eng-1']) {
        const linked = await owner.request('PUT', `${path}/issues/${name}`)
        assert.deepEqual([linked.status, linked.body.issues], [200, [{ id, key: 'ENG-1', title: 'One', status: 'todo', closes: false }]])
        assert.deepEqual((await owner.get(path)).body.issues, linked.body.issues)
        assert.deepEqual((await owner.delete(`${path}/issues/${name}`)).body.issues, [])
      }
      assert.equal((await owner.request('PUT', `${path}/issues/${randomUUID()}`)).status, 404)
    } finally {
      await setup.host.stop()
    }
  })
})

describe('an id made by the client', () => {
  test('becomes the id of the issue', async () => {
    const { client, team } = await setUp()
    const id = randomUUID()
    const created = await client.post('/issues', { id, teamId: team.id, title: 'Mine' })
    assert.deepEqual([created.status, created.body.id, created.body.key], [201, id, 'ENG-1'])
    assert.equal((await client.post('/issues', { id: 'ENG-1', teamId: team.id, title: 'x' })).status, 400)
  })

  test('sent again changes nothing, and answers with the issue as it is now', async () => {
    const { client, team, ids: [parentId] } = await setUp(1)
    const { client: member, session } = await signUpInvited(client)
    const id = randomUUID()
    const body = { id, teamId: team.id, title: 'Mine', assigneeId: session.user.id, parentKey: parentId }
    const created = await client.post('/issues', body)
    assert.deepEqual([created.status, created.body.key], [201, 'ENG-2'])
    assert.deepEqual(await client.post('/issues', body), { ...created, status: 200 })
    assert.deepEqual(await client.post('/issues', { ...body, id: id.toUpperCase() }), { ...created, status: 200 })

    // Even if the request could not create anything any more.
    const renamed = (await client.patch(`/issues/${id}`, { title: 'Renamed' })).body
    await client.delete('/issues/ENG-1')
    const again = await client.post('/issues', { ...body, title: 'Other', teamId: randomUUID() })
    assert.deepEqual([again.status, again.body.title, again.body.parent], [200, 'Renamed', null])
    assert.deepEqual(typesOf(again.body), [...typesOf(renamed), 'parent_removed'])

    assert.equal((await member.get('/notifications')).body.length, 1)
    assert.equal(await nextKey(client, team.id), 'ENG-3')
  })

  test('is free again after a request that was refused', async () => {
    const { client, team } = await setUp()
    const id = randomUUID()
    assert.equal((await client.post('/issues', { id, teamId: team.id, title: 'x', parentKey: 'ENG-9' })).status, 400)
    assert.equal((await client.post('/issues', { id, teamId: team.id, title: 'x' })).status, 201)
  })

  test('is refused if anything else has it, without saying what', async () => {
    const { client, team, ids: [id] } = await setUp(1)
    const { client: member } = await signUpInvited(client)
    const { client: stranger, team: elsewhere } = await setUp()
    const ofColleague = await member.post('/issues', { id, teamId: team.id, title: 'x' })
    const ofStranger = await stranger.post('/issues', { id, teamId: elsewhere.id, title: 'x' })
    assert.deepEqual([ofColleague.status, ofColleague.body.error.code], [409, 'id_taken'])
    assert.deepEqual(ofStranger, ofColleague)
    assert.doesNotMatch(ofColleague.body.error.message, /issue|workspace|ENG/i)

    assert.equal((await client.get('/issues/ENG-1')).body.title, 'Issue 1')
    assert.equal(await nextKey(member, team.id), 'ENG-2')
    assert.equal(await nextKey(stranger, elsewhere.id), 'ENG-1')
  })

  test('sent several times at once creates one issue', async () => {
    const { client, team, ids: [parentId] } = await setUp(1)
    const design = await createTeam(client, 'Design', 'DES')
    const { client: member, session } = await signUpInvited(client)
    const rounds = 8
    for (let round = 0; round < rounds; round++) {
      const id = randomUUID()
      const body = { id, teamId: team.id, title: 'Mine', assigneeId: session.user.id }
      const answers = await Promise.all([
        client.post('/issues', body),
        client.post('/issues', { ...body, parentKey: parentId }),
        client.post('/issues', { ...body, id: id.toUpperCase() }),
        client.post('/issues', { ...body, teamId: design.id, parentKey: parentId }),
      ])
      assert.deepEqual(statusesOf(answers), [200, 200, 200, 201])
      for (const { body: issue } of answers) assert.deepEqual(issue, answers[0].body)
      assert.equal(answers[0].body.id, id)
      assert.equal(typesOf(answers[0].body).filter((type) => type === 'created').length, 1)
    }
    assert.equal((await member.get('/notifications')).body.length, rounds)
    const numbers = await Promise.all([team, design].map(async ({ id }) => Number((await nextKey(client, id)).split('-')[1])))
    // One was there before, and each team's next number is one more than it has.
    assert.equal(numbers[0] + numbers[1], 1 + rounds + 2)
  })

  test('sent by two people at once goes to one of them', async () => {
    const { client, team } = await setUp()
    const { client: member } = await signUpInvited(client)
    const { client: stranger, team: elsewhere } = await setUp()
    for (let round = 0; round < 8; round++) {
      const id = randomUUID()
      const answers = await Promise.all([
        client.post('/issues', { id, teamId: team.id, title: 'x' }),
        member.post('/issues', { id, teamId: team.id, title: 'x' }),
        stranger.post('/issues', { id, teamId: elsewhere.id, title: 'x' }),
      ])
      assert.deepEqual(statusesOf(answers), [201, 409, 409])
    }
  })

  test('does not get in the way of other changes at the same time', async () => {
    const { client, team, ids: [first, second] } = await setUp(2)
    for (let round = 0; round < 8; round++) {
      const id = randomUUID()
      const body = { id, teamId: team.id, title: 'Mine', parentKey: first }
      const answers = await Promise.all([
        client.post('/issues', body),
        client.patch(`/issues/${second}`, { parentKey: round % 2 ? null : first }),
        client.post('/issues', body),
        client.post('/issues', { teamId: team.id, title: 'Other', parentKey: first }),
        client.patch(`/issues/${first}`, { title: `Round ${round}` }),
      ])
      assert.deepEqual(statusesOf(answers), [200, 200, 200, 201, 201])
    }
  })
})
