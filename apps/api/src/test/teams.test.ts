import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

const namesIn = async (client: Client, teamId: string) =>
  (await client.get(`/teams/${teamId}/members`)).body.map((member: { name: string }) => member.name)

describe('team settings', () => {
  test('anyone in the workspace can change the name, icon and colour of a team', async () => {
    const { client: owner } = await signUpOwner()
    const { client: member } = await signUpInvited(owner)
    const team = await createTeam(owner)

    const renamed = await member.patch(`/teams/${team.id}`, { name: ' Platform ' })
    assert.equal(renamed.status, 200)
    assert.deepEqual(renamed.body, { ...team, name: 'Platform', joined: false })

    await member.patch(`/teams/${team.id}`, { icon: 'flame', color: '#F472B6', closeOnMerge: true })
    const [saved] = (await owner.get('/teams')).body
    assert.deepEqual(saved, { ...team, name: 'Platform', icon: 'flame', color: '#f472b6', closeOnMerge: true, joined: true })
  })

  test('the icon can be an emoji or an image', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

    for (const icon of ['🚀', '❤️', '👩‍🚀', '🇳🇴', `data:image/png;base64,${png}`]) {
      assert.equal((await client.patch(`/teams/${team.id}`, { icon })).status, 200)
      assert.equal((await client.get('/teams')).body[0].icon, icon)
    }

    const base64 = (text: string) => Buffer.from(text).toString('base64')
    const refused = [
      '🚀🚀',
      '7',
      'https://example.com/icon.png',
      `data:image/png;base64,${base64('hello')}`,
      `data:image/svg+xml;base64,${base64('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`,
      `data:image/png;base64,${png.replace('==', 'A'.repeat(60_000))}`,
    ]
    for (const icon of refused) {
      assert.equal((await client.patch(`/teams/${team.id}`, { icon })).status, 400)
    }
  })

  test('the ID stays as it is, and unknown icons and colours are refused', async () => {
    const { client } = await signUpOwner()
    const team = await createTeam(client)
    for (const changes of [{ name: ' ' }, { icon: 'rocket' }, { color: 'red' }, { color: 'url(//example.com)' }]) {
      assert.equal((await client.patch(`/teams/${team.id}`, changes)).status, 400)
    }
    assert.equal((await client.patch(`/teams/${team.id}`, { key: 'NEW' })).status, 200)
    assert.deepEqual((await client.get('/teams')).body, [team])
  })
})

describe('team members', () => {
  test('people can be added, taken out and leave', async () => {
    const { client: owner, session } = await signUpOwner('Owner')
    const { client: member, session: joined } = await signUpInvited(owner, 'Member')
    const team = await createTeam(owner)
    assert.deepEqual(await namesIn(member, team.id), ['Owner'])

    const path = `/teams/${team.id}/members/${joined.user.id}`
    assert.equal((await owner.request('PUT', path)).status, 204)
    assert.equal((await owner.request('PUT', path)).status, 204)
    assert.deepEqual(await namesIn(owner, team.id), ['Member', 'Owner'])
    assert.equal((await member.get('/teams')).body[0].joined, true)

    const issue = await owner.post('/issues', { teamId: team.id, title: 'Theirs', assigneeId: joined.user.id })
    assert.equal((await member.delete(path)).status, 204)
    assert.equal((await member.delete(`/teams/${team.id}/members/${session.user.id}`)).status, 204)
    assert.deepEqual(await namesIn(owner, team.id), [])
    assert.equal((await owner.get(`/issues/${issue.body.key}`)).body.assignee.id, joined.user.id)
  })

  test('only people of the workspace can be added', async () => {
    const { client } = await signUpOwner()
    const { session: stranger } = await signUpOwner('Stranger', 'Elsewhere')
    const team = await createTeam(client)
    assert.equal((await client.request('PUT', `/teams/${team.id}/members/${stranger.user.id}`)).status, 404)
    assert.equal((await client.request('PUT', `/teams/${team.id}/members/nobody`)).status, 404)
    assert.deepEqual(await namesIn(client, team.id), ['Owner'])
  })
})

test("another workspace's team cannot be read or changed", async () => {
  const { client: owner, session } = await signUpOwner()
  const team = await createTeam(owner)
  const { client: stranger, session: other } = await signUpOwner('Stranger', 'Elsewhere')

  for (const id of [team.id, 'nothing']) {
    assert.equal((await stranger.patch(`/teams/${id}`, { name: 'Mine' })).status, 404)
    assert.equal((await stranger.post(`/teams/${id}/join`)).status, 404)
    assert.equal((await stranger.get(`/teams/${id}/members`)).status, 404)
    assert.equal((await stranger.request('PUT', `/teams/${id}/members/${other.user.id}`)).status, 404)
    assert.equal((await stranger.delete(`/teams/${id}/members/${session.user.id}`)).status, 404)
  }
  assert.deepEqual((await owner.get('/teams')).body, [team])
  assert.deepEqual(await namesIn(owner, team.id), ['Owner'])
})
