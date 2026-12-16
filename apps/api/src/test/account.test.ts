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

  test('an API token cannot change the account', async () => {
    const { client } = await signUpOwner()
    const { token } = (await client.post('/tokens', { name: 'Script' })).body
    const bearer = { Authorization: `Bearer ${token}` }
    const response = await createClient().request('PATCH', '/account', { name: 'Hacked' }, bearer)
    assert.equal(response.status, 403)
  })
})
