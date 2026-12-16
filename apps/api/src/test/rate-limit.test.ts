import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { PASSWORD, closeDatabase, createClient, signUpOwner } from './helpers.ts'

after(closeDatabase)

describe('rate limits', () => {
  test('guessing a password is cut off, even when the next guess would be right', async () => {
    const { email } = await signUpOwner()
    const attacker = createClient()
    for (let attempt = 1; attempt <= 10; attempt++) {
      const wrong = await attacker.post('/auth/sign-in', { email, password: `guess-${attempt}` })
      assert.equal(wrong.status, 401)
    }
    const blocked = await attacker.post('/auth/sign-in', { email, password: PASSWORD })
    assert.equal(blocked.status, 429)
    assert.equal(blocked.body.error.code, 'rate_limited')

    // The account's owner, on their own connection, is not locked out by it.
    assert.equal((await createClient().post('/auth/sign-in', { email, password: PASSWORD })).status, 200)
  })

  test('signing in successfully clears the strikes for that browser', async () => {
    const { email } = await signUpOwner()
    const forgetful = createClient()
    for (let round = 0; round < 3; round++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        await forgetful.post('/auth/sign-in', { email, password: 'not-it' })
      }
      assert.equal((await forgetful.post('/auth/sign-in', { email, password: PASSWORD })).status, 200)
    }
  })

  test('guesses at one account from many addresses are cut off too', async () => {
    const { email } = await signUpOwner()
    let last = 0
    for (let attempt = 1; attempt <= 51; attempt++) {
      last = (await createClient().post('/auth/sign-in', { email, password: 'spray' })).status
    }
    assert.equal(last, 429)
  })

  test('the current-password check on account changes is limited per account', async () => {
    const { client } = await signUpOwner()
    for (let attempt = 1; attempt <= 10; attempt++) {
      const wrong = await client.post('/account/password', { currentPassword: 'nope', newPassword: 'new-password-1' })
      assert.equal(wrong.status, 400)
    }
    const blocked = await client.post('/account/password', { currentPassword: PASSWORD, newPassword: 'new-password-1' })
    assert.equal(blocked.status, 429)
  })

  test('one address cannot register apps without end', async () => {
    const flooder = createClient()
    let last = 0
    for (let attempt = 1; attempt <= 31; attempt++) {
      last = (await flooder.post('/oauth/register', { redirect_uris: ['https://app.example/cb'] })).status
    }
    assert.equal(last, 429)
    assert.equal((await createClient().post('/oauth/register', { redirect_uris: ['https://app.example/cb'] })).status, 201)
  })
})
