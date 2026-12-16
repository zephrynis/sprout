import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { PASSWORD, closeDatabase, createClient, signUpOwner, uniqueEmail } from './helpers.ts'

after(closeDatabase)

describe('accounts', () => {
  test('signing up creates a workspace, signs in and makes you its owner', async () => {
    const { client, session } = await signUpOwner('Sam', 'Acme')
    assert.equal(session.user.name, 'Sam')
    assert.equal(session.workspace.name, 'Acme')
    assert.equal(session.role, 'owner')

    const current = await client.get('/auth/session')
    assert.equal(current.status, 200)
    assert.equal(current.body.workspace.id, session.workspace.id)
  })

  test('a new workspace starts with default labels and no teams', async () => {
    const { client } = await signUpOwner()
    const labels = await client.get('/labels')
    assert.deepEqual(labels.body.map((label: { name: string }) => label.name), ['Bug', 'Feature', 'Improvement'])
    assert.deepEqual((await client.get('/teams')).body, [])
  })

  test('an email can only be registered once, whatever its case', async () => {
    const { email } = await signUpOwner()
    const again = await createClient().post('/auth/sign-up', {
      name: 'Copy',
      email: email.toUpperCase(),
      password: PASSWORD,
      workspaceName: 'Other',
    })
    assert.equal(again.status, 409)
    assert.equal(again.body.error.code, 'email_taken')
  })

  test('sign-up validates its input', async () => {
    const client = createClient()
    const base = { name: 'Sam', email: uniqueEmail(), password: PASSWORD, workspaceName: 'Acme' }
    assert.equal((await client.post('/auth/sign-up', { ...base, password: 'short' })).status, 400)
    assert.equal((await client.post('/auth/sign-up', { ...base, email: 'not-an-email' })).status, 400)
    // Neither a workspace name nor an invite.
    assert.equal((await client.post('/auth/sign-up', { ...base, workspaceName: undefined })).status, 400)
  })

  test('signing in needs the right password and does not reveal whether the email exists', async () => {
    const { email } = await signUpOwner()
    const client = createClient()

    const wrong = await client.post('/auth/sign-in', { email, password: 'wrong-password' })
    const unknown = await client.post('/auth/sign-in', { email: uniqueEmail(), password: PASSWORD })
    assert.equal(wrong.status, 401)
    assert.deepEqual(wrong.body, unknown.body)

    const right = await client.post('/auth/sign-in', { email: ` ${email.toUpperCase()} `, password: PASSWORD })
    assert.equal(right.status, 200)
    assert.equal((await client.get('/auth/session')).status, 200)
  })

  test('signing out ends the session', async () => {
    const { client } = await signUpOwner()
    assert.equal((await client.post('/auth/sign-out')).status, 204)
    assert.equal((await client.get('/auth/session')).status, 401)
    assert.equal((await client.get('/teams')).status, 401)
  })

  test('a form post from another site is rejected', async () => {
    const { client } = await signUpOwner()
    // What a hidden form on a malicious page could send: no JSON, the victim's cookie, a foreign origin.
    const forged = await client.request('POST', '/auth/sign-out', undefined, {
      Origin: 'https://evil.example',
    })
    assert.equal(forged.status, 403)
    assert.equal((await client.get('/auth/session')).status, 200)
  })

  test('everything outside /auth requires a session', async () => {
    const client = createClient()
    for (const path of ['/teams', '/issues', '/members', '/labels', '/notifications', '/workspaces']) {
      assert.equal((await client.get(path)).status, 401, path)
    }
  })
})
