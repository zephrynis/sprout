import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

async function createDoc(client: Client, teamId: string, input: { title?: string; content?: string } = {}) {
  const response = await client.post('/docs', { teamId, title: 'Handbook', ...input })
  assert.equal(response.status, 201)
  return response.body
}

describe('documents', () => {
  test('are listed for their team without their content, the one that changed last first', async () => {
    const { client, session } = await signUpOwner()
    const team = await createTeam(client)
    const other = await createTeam(client, 'Design', 'DES')
    const first = await createDoc(client, team.id, { title: ' First ', content: '# Hello' })
    const second = await createDoc(client, team.id, { title: 'Second' })
    const third = await createDoc(client, other.id, { title: 'Third' })
    assert.equal(first.title, 'First')
    assert.equal(first.createdById, session.user.id)
    assert.equal(first.updatedById, session.user.id)

    const titles = async (path: string) => (await client.get(path)).body.map((doc: { title: string }) => doc.title)
    assert.deepEqual(await titles(`/docs?teamId=${team.id}`), ['Second', 'First'])
    await client.patch(`/docs/${first.id}`, { title: 'First again' })
    assert.deepEqual(await titles(`/docs?teamId=${team.id}`), ['First again', 'Second'])
    assert.deepEqual(await titles('/docs'), ['First again', 'Third', 'Second'])
    assert.ok(!('content' in (await client.get('/docs')).body[0]))
    assert.equal((await client.get(`/docs/${first.id}`)).body.content, '# Hello')
    assert.equal(second.content, '')
    assert.equal(third.teamId, other.id)
  })

  test('anyone in the workspace can change and delete them', async () => {
    const { client: owner } = await signUpOwner()
    const { client: member, session } = await signUpInvited(owner)
    const team = await createTeam(owner)
    const doc = await createDoc(owner, team.id)

    const changed = await member.patch(`/docs/${doc.id}`, { content: 'New text' })
    assert.equal(changed.status, 200)
    assert.equal(changed.body.content, 'New text')
    assert.equal(changed.body.updatedById, session.user.id)
    assert.notEqual(changed.body.createdById, session.user.id)

    assert.equal((await member.delete(`/docs/${doc.id}`)).status, 204)
    assert.equal((await owner.get(`/docs/${doc.id}`)).status, 404)
    assert.equal((await owner.delete(`/docs/${doc.id}`)).status, 404)
  })

  test('a version that someone has not seen is not replaced', async () => {
    const { client: owner } = await signUpOwner()
    const { client: member } = await signUpInvited(owner)
    const team = await createTeam(owner)
    const doc = await createDoc(owner, team.id, { content: 'One' })
    const path = `/docs/${doc.id}`

    // A new title is not a new version of the content.
    assert.equal((await member.patch(path, { title: 'Renamed' })).body.revision, doc.revision)
    const saved = await owner.patch(path, { content: 'Two', baseRevision: doc.revision })
    assert.equal(saved.body.revision, doc.revision + 1)

    const refused = await member.patch(path, { content: 'Three', baseRevision: doc.revision })
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error.code, 'doc_changed')
    assert.equal((await owner.get(path)).body.content, 'Two')
    assert.equal((await member.patch(path, { content: 'Three', baseRevision: saved.body.revision })).body.content, 'Three')

    const both = await Promise.all([owner, member].map((client) => client.patch(path, { content: `By ${client === owner}`, baseRevision: doc.revision + 2 })))
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409])
  })

  test('saving what is there already changes nothing', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    const doc = await createDoc(client, team.id, { content: 'Same' })
    assert.deepEqual((await client.patch(`/docs/${doc.id}`, { title: 'Handbook', content: 'Same' })).body, doc)
    assert.deepEqual((await client.patch(`/docs/${doc.id}`, {})).body, doc)
  })

  test('another workspace cannot reach them', async () => {
    const { client } = await signUpOwner()
    const { client: stranger } = await signUpOwner('Stranger', 'Elsewhere')
    const team = await createTeam(client)
    const doc = await createDoc(client, team.id)
    assert.deepEqual((await stranger.get('/docs')).body, [])
    assert.deepEqual((await stranger.get(`/docs?teamId=${team.id}`)).body, [])
    assert.equal((await stranger.get(`/docs/${doc.id}`)).status, 404)
    assert.equal((await stranger.patch(`/docs/${doc.id}`, { title: 'Mine' })).status, 404)
    assert.equal((await stranger.delete(`/docs/${doc.id}`)).status, 404)
    assert.equal((await stranger.post('/docs', { teamId: team.id, title: 'Mine' })).status, 400)
    assert.equal((await client.get(`/docs/${doc.id}`)).body.title, 'Handbook')
  })

  test('what makes no sense is refused', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    const doc = await createDoc(client, team.id)
    assert.equal((await client.post('/docs', { teamId: team.id, title: ' ' })).status, 400)
    assert.equal((await client.post('/docs', { title: 'Without a team' })).status, 400)
    assert.equal((await client.patch(`/docs/${doc.id}`, { title: '' })).status, 400)
    assert.equal((await client.patch(`/docs/${doc.id}`, { content: 'a'.repeat(100_001) })).status, 400)
    assert.equal((await client.get('/docs?teamId=nothing')).status, 400)
    assert.equal((await client.get('/docs/nothing')).status, 404)
  })
})
