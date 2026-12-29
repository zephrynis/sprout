import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { PASSWORD, closeDatabase, createClient, signUpOwner, uniqueEmail } from './helpers.ts'

after(closeDatabase)

const signIn = (email: string, password: string) =>
  createClient().post('/auth/sign-in', { email, password })

describe('account settings', () => {
  test('changing your name needs no password and shows in the session', async () => {
    const { client } = await signUpOwner('Sam')
    const updated = await client.patch('/account', { name: '  Samira  ' })
    assert.equal(updated.status, 200)
    assert.equal(updated.body.user.name, 'Samira')
    assert.equal((await client.get('/auth/session')).body.user.name, 'Samira')
    assert.equal((await client.patch('/account', { name: ' ' })).status, 400)
  })

  test('changing your email needs your password, and you then sign in with the new one', async () => {
    const { client, email } = await signUpOwner()
    const next = uniqueEmail()

    assert.equal((await client.patch('/account', { email: next })).body.error.code, 'wrong_password')
    const wrong = await client.patch('/account', { email: next, currentPassword: 'not-it' })
    assert.equal(wrong.status, 400)

    const updated = await client.patch('/account', { email: next.toUpperCase(), currentPassword: PASSWORD })
    assert.equal(updated.body.user.email, next)
    assert.equal((await signIn(next, PASSWORD)).status, 200)
    assert.equal((await signIn(email, PASSWORD)).status, 401)
  })

  test("you cannot take someone else's email", async () => {
    const { email: taken } = await signUpOwner()
    const { client } = await signUpOwner()
    const response = await client.patch('/account', { email: taken, currentPassword: PASSWORD })
    assert.equal(response.status, 409)
    assert.equal(response.body.error.code, 'email_taken')
  })

  test('changing your password needs the current one and signs out your other sessions', async () => {
    const { client, email } = await signUpOwner()
    const elsewhere = createClient()
    await elsewhere.post('/auth/sign-in', { email, password: PASSWORD })

    const wrong = await client.post('/account/password', { currentPassword: 'nope', newPassword: 'new-password-1' })
    assert.equal(wrong.body.error.code, 'wrong_password')
    const short = await client.post('/account/password', { currentPassword: PASSWORD, newPassword: 'short' })
    assert.equal(short.status, 400)

    const changed = await client.post('/account/password', {
      currentPassword: PASSWORD,
      newPassword: 'new-password-1',
    })
    assert.equal(changed.status, 204)
    assert.equal((await client.get('/auth/session')).status, 200)
    assert.equal((await elsewhere.get('/auth/session')).status, 401)
    assert.equal((await signIn(email, PASSWORD)).status, 401)
    assert.equal((await signIn(email, 'new-password-1')).status, 200)
  })

  test('you can sign out your other sessions without changing anything', async () => {
    const { client, email } = await signUpOwner()
    const elsewhere = createClient()
    await elsewhere.post('/auth/sign-in', { email, password: PASSWORD })

    assert.deepEqual((await client.post('/account/sign-out-others')).body, { ended: 1 })
    assert.equal((await elsewhere.get('/auth/session')).status, 401)
    assert.equal((await client.get('/auth/session')).status, 200)
  })

  test('username and job title can be set; usernames are required, and unique whatever their case', async () => {
    const { client } = await signUpOwner('Sam')
    await client.patch('/account', { username: 'Sam.Smith', jobTitle: '  Designer ' })
    const profile = (await client.get('/account/profile')).body
    assert.equal(profile.username, 'sam.smith')
    assert.equal(profile.jobTitle, 'Designer')
    assert.equal(profile.avatarUrl, null)

    const { client: other } = await signUpOwner()
    const clash = await other.patch('/account', { username: 'SAM.SMITH' })
    assert.equal(clash.status, 409)
    assert.equal(clash.body.error.code, 'username_taken')
    assert.equal((await other.patch('/account', { username: 'a' })).status, 400)
    assert.equal((await other.patch('/account', { username: 'has space' })).status, 400)

    for (const username of [null, '']) assert.equal((await client.patch('/account', { username })).status, 400)
    await client.patch('/account', { jobTitle: '' })
    const cleared = (await client.get('/account/profile')).body
    assert.equal(cleared.username, 'sam.smith')
    assert.equal(cleared.jobTitle, null)
  })

  test('a new account gets a username made from its name', async () => {
    for (const [name, username] of [
      ['José  Núñez', 'jose.nunez'],
      ["J. R. O'Brien-Smith", 'j.r.obrien-smith'],
      ['Jose Nunez', 'jose.nunez2'],
      ['Bo', 'bo.user'],
      ['田中', 'user'],
      ['Maximiliana Featherstonehaugh-Cholmondeley', 'maximiliana.featherstoneha'],
    ]) {
      const { client } = await signUpOwner(name)
      assert.equal((await client.get('/account/profile')).body.username, username)
    }

    const twins = await Promise.all([signUpOwner('Twin One'), signUpOwner('Twin One')])
    const usernames = await Promise.all(twins.map(async ({ client }) => (await client.get('/account/profile')).body.username))
    assert.deepEqual(usernames.sort(), ['twin.one', 'twin.one2'])
  })

  test('a profile picture can be uploaded, is served to signed-in people, and can be removed', async () => {
    const { client, session } = await signUpOwner()
    // The smallest valid PNG: one transparent pixel.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

    const uploaded = await client.request('PUT', '/account/avatar', { image: `data:image/png;base64,${png}` })
    assert.equal(uploaded.status, 200)
    assert.match(uploaded.body.avatarUrl, new RegExp(`^/api/users/${session.user.id}/avatar\\?v=\\d+$`))

    const path = uploaded.body.avatarUrl.replace('/api', '')
    assert.equal((await client.get(path)).status, 200)
    assert.equal((await createClient().get(path)).status, 401)
    const members = (await client.get('/members')).body
    assert.equal(members[0].avatarUrl, uploaded.body.avatarUrl)

    // Not an image, and an SVG pretending to be one, are both refused.
    const text = Buffer.from('hello').toString('base64')
    assert.equal((await client.request('PUT', '/account/avatar', { image: `data:image/png;base64,${text}` })).status, 400)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')
    assert.equal((await client.request('PUT', '/account/avatar', { image: `data:image/svg+xml;base64,${svg}` })).status, 400)

    assert.equal((await client.delete('/account/avatar')).body.avatarUrl, null)
    assert.equal((await client.get(path)).status, 404)
  })

  test('your sessions list shows each device, and you can sign one out', async () => {
    const { client, email } = await signUpOwner()
    const phone = createClient()
    const signedIn = await phone.request(
      'POST',
      '/auth/sign-in',
      { email, password: PASSWORD },
      {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
        'X-Forwarded-For': '203.0.113.7, 10.0.0.1',
      },
    )
    assert.equal(signedIn.status, 200)

    const listed = await client.get('/account/sessions')
    assert.equal(listed.body.length, 2)
    const mine = listed.body.find((session: { current: boolean }) => session.current)
    const other = listed.body.find((session: { current: boolean }) => !session.current)
    assert.ok(mine)
    assert.match(other.userAgent, /iPhone/)
    assert.equal(other.ipAddress, '203.0.113.7')
    assert.ok(other.lastActiveAt)

    assert.equal((await client.delete(`/account/sessions/${mine.id}`)).status, 400)
    assert.equal((await client.delete(`/account/sessions/${other.id}`)).status, 204)
    assert.equal((await phone.get('/auth/session')).status, 401)
    assert.equal((await client.get('/account/sessions')).body.length, 1)

    // Someone else cannot see or end it.
    const { client: stranger } = await signUpOwner()
    assert.equal((await stranger.delete(`/account/sessions/${mine.id}`)).status, 404)
    assert.equal((await stranger.get('/account/sessions')).body.length, 1)
  })

  test('an API token cannot change the account', async () => {
    const { client } = await signUpOwner()
    const { token } = (await client.post('/tokens', { name: 'Script' })).body
    const bearer = { Authorization: `Bearer ${token}` }
    const response = await createClient().request('PATCH', '/account', { name: 'Hacked' }, bearer)
    assert.equal(response.status, 403)
  })
})
