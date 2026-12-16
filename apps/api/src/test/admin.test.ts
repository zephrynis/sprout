import assert from 'node:assert/strict'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import { type Client, PASSWORD, closeDatabase, createClient, signUpInvited, signUpOwner, uniqueEmail } from './helpers.ts'

/**
 * A stand-in OpenID Connect provider: serves discovery and keys, and hands out an ID token
 * with whatever claims the test queued for a code.
 */
async function startProvider() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' }
  const pending = new Map<string, Record<string, unknown>>()
  let issuer = ''

  const server: Server = createServer(async (request, response) => {
    const json = (body: unknown, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.url === '/.well-known/openid-configuration') {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      })
    }
    if (request.url === '/jwks') return json({ keys: [jwk] })
    if (request.url === '/token') {
      let body = ''
      for await (const chunk of request) body += chunk
      const claims = pending.get(new URLSearchParams(body).get('code') ?? '')
      if (!claims || !request.headers.authorization?.startsWith('Basic ')) return json({ error: 'invalid_grant' }, 400)
      const idToken = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(issuer)
        .setAudience('sprout-client')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
      return json({ access_token: 'unused', token_type: 'Bearer', id_token: idToken })
    }
    json({ error: 'not_found' }, 404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    issuer,
    /** Queues the claims the provider will vouch for when Sprout redeems `code`. */
    expect: (code: string, claims: Record<string, unknown>) => pending.set(code, claims),
    stop: () => new Promise((resolve) => server.close(resolve)),
  }
}

let provider: Awaited<ReturnType<typeof startProvider>>
let admin: Client
let adminEmail: string

before(async () => {
  provider = await startProvider()
  // The first account on a new instance administers it.
  const first = await signUpOwner('Ada Admin', 'Acme')
  admin = first.client
  adminEmail = first.email
})

after(async () => {
  await provider.stop()
  await closeDatabase()
})

const addProvider = (name = 'Company SSO', extra: object = {}) =>
  admin.post('/admin/providers', {
    name,
    issuer: provider.issuer,
    clientId: 'sprout-client',
    clientSecret: 'shh',
    ...extra,
  })

let codes = 0
/** Signs in through the stand-in provider as whoever `claims` describes. Returns the final redirect. */
async function sso(browser: Client, slug: string, claims: Record<string, unknown>, query = '') {
  const started = await browser.get(`/auth/oidc/${slug}/start${query}`)
  assert.equal(started.status, 302)
  const authorize = new URL(started.location!)
  assert.equal(authorize.origin, provider.issuer)
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')

  const code = `code-${++codes}`
  provider.expect(code, { ...claims, nonce: authorize.searchParams.get('nonce') })
  const finished = await browser.get(`/auth/oidc/${slug}/callback?code=${code}&state=${authorize.searchParams.get('state')}`)
  assert.equal(finished.status, 302)
  return finished.location!
}

describe('administrators', () => {
  test('the first account is the administrator; later ones are not', async () => {
    assert.equal((await admin.get('/auth/session')).body.isAdmin, true)
    const { client: other, session } = await signUpOwner('Otto')
    assert.equal(session.isAdmin, false)
    assert.equal((await other.get('/admin/settings')).status, 403)
    assert.equal((await other.get('/admin/providers')).status, 403)
    assert.equal((await createClient().get('/admin/settings')).status, 401)
  })

  test('an API token cannot reach admin settings, even an administrator\'s', async () => {
    const { token } = (await admin.post('/tokens', { name: 'Script' })).body
    const response = await createClient().request('GET', '/admin/settings', undefined, { Authorization: `Bearer ${token}` })
    assert.equal(response.status, 403)
  })

  test('administrators can make others administrators, but not change themselves', async () => {
    const { client: other, session } = await signUpOwner('Nia')
    const me = (await admin.get('/auth/session')).body.user.id

    assert.equal((await admin.patch(`/admin/users/${session.user.id}`, { isAdmin: true })).body.isAdmin, true)
    assert.equal((await other.get('/admin/settings')).status, 200)
    assert.equal((await admin.patch(`/admin/users/${me}`, { isAdmin: false })).status, 400)
    await admin.patch(`/admin/users/${session.user.id}`, { isAdmin: false })
    assert.equal((await other.get('/admin/settings')).status, 403)
  })
})

describe('sign-up and password settings', () => {
  test('closing sign-ups stops new workspaces but not invites', async () => {
    assert.deepEqual((await admin.patch('/admin/settings', { allowSignUp: false })).body, {
      allowSignUp: false,
      allowPasswordSignIn: true,
    })
    assert.equal((await createClient().get('/auth/config')).body.allowSignUp, false)

    const refused = await createClient().post('/auth/sign-up', {
      name: 'New',
      email: uniqueEmail(),
      password: PASSWORD,
      workspaceName: 'Mine',
    })
    assert.equal(refused.status, 403)
    assert.equal(refused.body.error.code, 'sign_up_disabled')
    await signUpInvited(admin)

    await admin.patch('/admin/settings', { allowSignUp: true })
  })

  test('password sign-in cannot be turned off without a provider; when off, only administrators get in', async () => {
    const { email } = await signUpOwner('Pat')
    const blocked = await admin.patch('/admin/settings', { allowPasswordSignIn: false })
    assert.equal(blocked.body.error.code, 'no_sign_in_method')

    const created = await addProvider('Lockout test')
    assert.equal((await admin.patch('/admin/settings', { allowPasswordSignIn: false })).status, 200)

    const signIn = (address: string, password = PASSWORD) =>
      createClient().post('/auth/sign-in', { email: address, password })
    assert.equal((await signIn(email)).body.error.code, 'password_disabled')
    // A wrong password still looks like any other failure.
    assert.equal((await signIn(email, 'wrong-password')).status, 401)
    assert.equal((await signIn(adminEmail)).status, 200)

    // The last way in cannot be removed or switched off.
    assert.equal((await admin.delete(`/admin/providers/${created.body.id}`)).body.error.code, 'no_sign_in_method')
    assert.equal((await admin.patch(`/admin/providers/${created.body.id}`, { enabled: false })).status, 400)

    await admin.patch('/admin/settings', { allowPasswordSignIn: true })
    assert.equal((await admin.delete(`/admin/providers/${created.body.id}`)).status, 204)
  })
})

describe('single sign-on providers', () => {
  test('a provider is listed on the sign-in page without its secret, and can be tested', async () => {
    const created = await addProvider('Company SSO')
    assert.equal(created.status, 201)
    assert.equal(created.body.slug, 'company-sso')
    assert.equal(created.body.clientSecret, undefined)
    assert.match(created.body.callbackUrl, /\/api\/auth\/oidc\/company-sso\/callback$/)

    const listed = await admin.get('/admin/providers')
    assert.ok(listed.body.every((row: object) => !('clientSecret' in row)))
    const config = await createClient().get('/auth/config')
    assert.deepEqual(config.body.providers, [{ slug: 'company-sso', name: 'Company SSO' }])

    assert.equal((await admin.post(`/admin/providers/${created.body.id}/test`)).body.ok, true)
    await admin.patch(`/admin/providers/${created.body.id}`, { issuer: 'http://127.0.0.1:9' })
    assert.equal((await admin.post(`/admin/providers/${created.body.id}/test`)).body.ok, false)
    await admin.patch(`/admin/providers/${created.body.id}`, { issuer: provider.issuer })

    assert.equal((await addProvider('Bad', { scopes: 'email' })).status, 400)
    assert.equal((await addProvider('Bad', { issuer: 'not a url' })).status, 400)
  })

  test('a new person signing in gets an account and a workspace, and is recognised next time', async () => {
    const browser = createClient()
    const email = uniqueEmail()
    const landed = await sso(browser, 'company-sso', { sub: 'u-1', email, email_verified: true, name: 'Sam Smith' }, '?redirect=/issues')
    assert.equal(landed, '/issues')

    const session = (await browser.get('/auth/session')).body
    assert.equal(session.user.name, 'Sam Smith')
    assert.equal(session.workspace.name, "Sam's workspace")
    assert.equal(session.role, 'owner')
    assert.equal(session.hasPassword, false)
    assert.equal(session.isAdmin, false)

    // Same person again, even though the provider now reports a different email.
    const again = createClient()
    assert.equal(await sso(again, 'company-sso', { sub: 'u-1', email: uniqueEmail(), email_verified: true }), '/inbox')
    assert.equal((await again.get('/auth/session')).body.user.id, session.user.id)

    // Without a password, the account cannot sign in with one, until it sets one.
    assert.equal((await createClient().post('/auth/sign-in', { email, password: PASSWORD })).status, 401)
    assert.equal((await browser.post('/account/password', { newPassword: PASSWORD })).status, 204)
    assert.equal((await createClient().post('/auth/sign-in', { email, password: PASSWORD })).status, 200)
  })

  test('an existing account is linked by email only when the provider has verified it', async () => {
    const { email, session } = await signUpOwner('Existing')

    const unverified = await sso(createClient(), 'company-sso', { sub: 'u-2', email, email_verified: false })
    assert.equal(unverified, '/sign-in?error=email_unverified')

    const browser = createClient()
    assert.equal(await sso(browser, 'company-sso', { sub: 'u-2', email: email.toUpperCase(), email_verified: true }), '/inbox')
    assert.equal((await browser.get('/auth/session')).body.user.id, session.user.id)
  })

  test('following an invite through single sign-on joins that workspace', async () => {
    const invite = (await admin.post('/invites')).body.token
    await admin.patch('/admin/settings', { allowSignUp: false })

    const closed = await sso(createClient(), 'company-sso', { sub: 'u-3', email: uniqueEmail(), email_verified: true })
    assert.equal(closed, '/sign-in?error=invite_required')

    const browser = createClient()
    const claims = { sub: 'u-4', email: uniqueEmail(), email_verified: true, name: 'Invited' }
    assert.equal(await sso(browser, 'company-sso', claims, `?invite=${invite}`), '/inbox')
    const session = (await browser.get('/auth/session')).body
    assert.equal(session.workspace.name, 'Acme')
    assert.equal(session.role, 'member')

    await admin.patch('/admin/settings', { allowSignUp: true })
  })

  test('a provider can be limited to people who already have accounts', async () => {
    const [company] = (await admin.get('/admin/providers')).body
    await admin.patch(`/admin/providers/${company.id}`, { createAccounts: false })
    const refused = await sso(createClient(), 'company-sso', { sub: 'u-5', email: uniqueEmail(), email_verified: true })
    assert.equal(refused, '/sign-in?error=no_account')
    await admin.patch(`/admin/providers/${company.id}`, { createAccounts: true })
  })

  test('a sign-in cannot be finished in another browser, replayed, or forged', async () => {
    const browser = createClient()
    const started = await browser.get('/auth/oidc/company-sso/start')
    const authorize = new URL(started.location!)
    const state = authorize.searchParams.get('state')
    provider.expect('code-x', { sub: 'u-6', email: uniqueEmail(), email_verified: true, nonce: authorize.searchParams.get('nonce') })
    const callback = `/auth/oidc/company-sso/callback?code=code-x&state=${state}`

    // Someone else's browser, which never started this sign-in.
    assert.equal((await createClient().get(callback)).location, '/sign-in?error=sign_in_expired')
    // That attempt used the state up, so the original browser cannot finish it either.
    assert.equal((await browser.get(callback)).location, '/sign-in?error=sign_in_expired')

    // A token whose nonce does not match the attempt is refused.
    const second = createClient()
    const begun = new URL((await second.get('/auth/oidc/company-sso/start')).location!)
    provider.expect('code-y', { sub: 'u-6', email: uniqueEmail(), email_verified: true, nonce: 'someone-elses' })
    const forged = await second.get(`/auth/oidc/company-sso/callback?code=code-y&state=${begun.searchParams.get('state')}`)
    assert.equal(forged.location, '/sign-in?error=sign_in_failed')
    assert.equal((await second.get('/auth/session')).status, 401)
  })

  test('a disabled or unknown provider cannot be used', async () => {
    const extra = (await addProvider('Second')).body
    await admin.patch(`/admin/providers/${extra.id}`, { enabled: false })
    assert.equal((await createClient().get('/auth/oidc/second/start')).location, '/sign-in?error=provider_unavailable')
    assert.equal((await createClient().get('/auth/oidc/nope/start')).location, '/sign-in?error=provider_unavailable')
    assert.equal((await createClient().get('/auth/config')).body.providers.length, 1)
  })
})
