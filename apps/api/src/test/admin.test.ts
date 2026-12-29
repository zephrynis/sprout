import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, afterEach, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import { type Client, PASSWORD, type Response, closeDatabase, createClient, signUpInvited, signUpOwner, uniqueEmail } from './helpers.ts'

// Loaded after the helpers, which choose the test database.
const { encryptStoredClientSecrets } = await import('../client-secrets.ts')
const { db, pool } = await import('../db/client.ts')
const { oidcProviders } = await import('../db/schema.ts')

/**
 * A stand-in OpenID Connect provider: serves discovery and keys, and hands out an ID token
 * with whatever claims the test queued for a code.
 */
async function startProvider() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' }
  const pending = new Map<string, Record<string, unknown>>()
  let issuer = ''
  let receivedSecret: string | null = null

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
      const credentials = Buffer.from(request.headers.authorization.slice('Basic '.length), 'base64').toString()
      receivedSecret = decodeURIComponent(credentials.split(':')[1])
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
    /** The client secret Sprout last sent. */
    receivedSecret: () => receivedSecret,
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
/**
 * Goes to the stand-in provider and back as whoever `claims` describes, stopping just before
 * Sprout hears the answer. Returns the address that delivers it.
 */
async function ssoCallback(browser: Client, slug: string, claims: Record<string, unknown>, query = '') {
  const started = await browser.get(`/auth/oidc/${slug}/start${query}`)
  assert.equal(started.status, 302)
  const authorize = new URL(started.location!)
  assert.equal(authorize.origin, provider.issuer)
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')

  const code = `code-${++codes}`
  provider.expect(code, { ...claims, nonce: authorize.searchParams.get('nonce') })
  return `/auth/oidc/${slug}/callback?code=${code}&state=${authorize.searchParams.get('state')}`
}

/** Signs in through the stand-in provider as whoever `claims` describes. Returns the final redirect. */
async function sso(browser: Client, slug: string, claims: Record<string, unknown>, query = '') {
  const finished = await browser.get(await ssoCallback(browser, slug, claims, query))
  assert.equal(finished.status, 302)
  return finished.location!
}

/**
 * Sends requests that all need the same account's row while something else holds it, each once
 * the one before is waiting, then lets go. The first one sent is the first to get the row.
 * `meanwhile` runs once they are all waiting.
 */
async function queuedForUser(userId: string, requests: (() => Promise<Response>)[], meanwhile?: () => Promise<void>) {
  const holder = await pool.connect()
  const running: Promise<Response>[] = []
  try {
    await holder.query('begin')
    await holder.query('select 1 from users where id = $1 for update', [userId])
    for (const send of requests) {
      running.push(send())
      const deadline = Date.now() + 10_000
      for (;;) {
        const { rows } = await pool.query(
          "select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        )
        if (rows[0].waiting >= running.length) break
        assert.ok(Date.now() < deadline, `Request ${running.length} never waited for the account.`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    await meanwhile?.()
  } finally {
    await holder.query('rollback')
    holder.release()
  }
  return Promise.all(running)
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
      allowPublicProjects: false,
      checkForReleases: true,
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
    const { email, session } = await signUpInvited(admin)

    // The same goes for an existing account that was removed from its only workspace.
    await admin.delete(`/members/${session.user.id}`)
    const signIn = (extra: object) => createClient().post('/auth/sign-in', { email, password: PASSWORD, ...extra })
    const closed = await signIn({ workspaceName: 'Mine' })
    assert.equal(closed.status, 403)
    assert.equal(closed.body.error.code, 'sign_up_disabled')
    const invite = (await admin.post('/invites')).body.token
    assert.equal((await signIn({ inviteToken: invite })).body.workspace.name, 'Acme')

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

  test('someone removed from their only workspace gets a new one, unless sign-ups are closed', async () => {
    const claims = { sub: 'u-removed', email: uniqueEmail(), email_verified: true, name: 'Rae Moved' }
    const invite = (await admin.post('/invites')).body.token
    const first = createClient()
    await sso(first, 'company-sso', claims, `?invite=${invite}`)
    const { user, workspace } = (await first.get('/auth/session')).body
    const remove = () => admin.delete(`/members/${user.id}`)
    assert.equal((await remove()).status, 204)

    await admin.patch('/admin/settings', { allowSignUp: false })
    const refused = createClient()
    assert.equal(await sso(refused, 'company-sso', claims), '/sign-in?error=no_workspace')
    assert.equal((await refused.get('/auth/session')).status, 401)
    // An invite still works.
    const invited = createClient()
    assert.equal(await sso(invited, 'company-sso', claims, `?invite=${invite}`), '/inbox')
    assert.equal((await invited.get('/auth/session')).body.workspace.id, workspace.id)
    assert.equal((await remove()).status, 204)
    await admin.patch('/admin/settings', { allowSignUp: true })

    const browser = createClient()
    assert.equal(await sso(browser, 'company-sso', claims), '/inbox')
    const session = (await browser.get('/auth/session')).body
    assert.equal(session.user.id, user.id)
    assert.equal(session.workspace.name, "Rae's workspace")
    assert.equal(session.role, 'owner')
  })

  test('signing in many times at once without a workspace creates only one', { timeout: 30_000 }, async () => {
    const claims = { sub: 'u-at-once', email: uniqueEmail(), email_verified: true, name: 'Ona Once' }
    const invite = (await admin.post('/invites')).body.token
    const first = createClient()
    await sso(first, 'company-sso', claims, `?invite=${invite}`)
    const { user } = (await first.get('/auth/session')).body
    assert.equal((await admin.delete(`/members/${user.id}`)).status, 204)

    // More sign-ins than the database pool has connections.
    const browsers = Array.from({ length: pool.options.max + 2 }, () => createClient())
    const landed = await Promise.all(browsers.map((browser) => sso(browser, 'company-sso', claims)))
    assert.deepEqual(new Set(landed), new Set(['/inbox']))
    const opened = await Promise.all(browsers.map(async (browser) => (await browser.get('/auth/session')).body.workspace.id))
    assert.equal(new Set(opened).size, 1)
    assert.equal((await browsers[0].get('/workspaces')).body.length, 1)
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

describe('linked sign-ins', () => {
  const linkable = async (browser: Client) => (await browser.get('/account/identities')).body

  /** Goes to the provider to link it to whoever `browser` is signed in as. Returns the address that finishes it. */
  async function linkCallback(browser: Client, slug: string, sub: string) {
    const started = await browser.post('/account/identities/link', { provider: slug })
    assert.equal(started.status, 200)
    const authorize = new URL(started.body.redirectTo)
    const code = `code-${++codes}`
    provider.expect(code, { sub, nonce: authorize.searchParams.get('nonce') })
    return `/auth/oidc/${slug}/callback?code=${code}&state=${authorize.searchParams.get('state')}`
  }

  /** Links the provider to whoever `browser` is signed in as, returning from it in `returning`. */
  const link = async (browser: Client, slug: string, sub: string, returning = browser) =>
    (await returning.get(await linkCallback(browser, slug, sub))).location

  test('a provider can be linked, used to sign in, and unlinked', async () => {
    const slug = (await addProvider('Linkable')).body.slug
    const { client, session } = await signUpOwner('Lin')
    assert.ok((await linkable(client)).available.some((row: { slug: string }) => row.slug === slug))

    // No email in the claims: being signed in is what proves the account is theirs.
    assert.equal(await link(client, slug, 'lin'), `/account/connected-accounts?linked=${slug}`)
    const { identities, available } = await linkable(client)
    assert.deepEqual(identities.map((row: { name: string }) => row.name), ['Linkable'])
    assert.ok(!available.some((row: { slug: string }) => row.slug === slug))
    // Linking again changes nothing.
    await link(client, slug, 'lin')
    assert.equal((await linkable(client)).identities.length, 1)

    const elsewhere = createClient()
    assert.equal(await sso(elsewhere, slug, { sub: 'lin' }), '/inbox')
    assert.equal((await elsewhere.get('/auth/session')).body.user.id, session.user.id)

    // Someone else can neither take the identity nor remove it.
    const { client: other } = await signUpOwner('Oth')
    assert.equal(await link(other, slug, 'lin'), '/account/connected-accounts?error=identity_taken')
    assert.equal((await other.delete(`/account/identities/${identities[0].id}`)).status, 404)

    assert.equal((await client.delete(`/account/identities/${identities[0].id}`)).status, 204)
    assert.equal((await linkable(client)).identities.length, 0)
  })

  test('linking must be finished by the person who started it', async () => {
    const { client } = await signUpOwner('Mal')
    const { client: victim } = await signUpOwner('Vic')
    assert.equal(await link(client, 'linkable', 'mal', victim), '/sign-in?error=sign_in_expired')
    assert.equal((await linkable(victim)).identities.length, 0)

    // Same browser, but signed in as someone else by the time the provider answers.
    const started = await client.post('/account/identities/link', { provider: 'linkable' })
    const authorize = new URL(started.body.redirectTo)
    provider.expect('code-switch', { sub: 'mal', nonce: authorize.searchParams.get('nonce') })
    const { email } = await signUpOwner('Second')
    await client.post('/auth/sign-in', { email, password: PASSWORD })
    const back = await client.get(`/auth/oidc/linkable/callback?code=code-switch&state=${authorize.searchParams.get('state')}`)
    assert.equal(back.location, '/account/connected-accounts?error=sign_in_expired')
    assert.equal((await linkable(client)).identities.length, 0)
  })

  test('signing in by email while linking the same identity: both finish', { timeout: 30_000 }, async () => {
    const { client, email, session } = await signUpOwner('Bo Both')
    const browser = createClient()
    const signIn = await ssoCallback(browser, 'linkable', { sub: 'both', email, email_verified: true })
    const linking = await linkCallback(client, 'linkable', 'both')

    // The sign-in gets the account first, by when the link has added the identity they both want.
    const [signedIn, linked] = await queuedForUser(session.user.id, [() => browser.get(signIn), () => client.get(linking)])
    assert.equal(signedIn.location, '/inbox')
    assert.equal(linked.location, '/account/connected-accounts?linked=linkable')
    assert.equal((await browser.get('/auth/session')).body.user.id, session.user.id)
    assert.equal((await linkable(client)).identities.length, 1)
  })

  test('signing in by email fails if someone else links the identity meanwhile', { timeout: 30_000 }, async () => {
    const { client, email, session } = await signUpOwner('Eve Email')
    const { client: other } = await signUpOwner('Lou Linked')
    const browser = createClient()
    const signIn = await ssoCallback(browser, 'linkable', { sub: 'contested', email, email_verified: true })

    const [signedIn] = await queuedForUser(session.user.id, [() => browser.get(signIn)], async () => {
      assert.equal(await link(other, 'linkable', 'contested'), '/account/connected-accounts?linked=linkable')
    })
    assert.equal(signedIn.location, '/sign-in?error=sign_in_failed')
    assert.equal((await browser.get('/auth/session')).status, 401)
    assert.equal((await linkable(client)).identities.length, 0)
    assert.equal((await linkable(other)).identities.length, 1)
  })

  test('following an invite by password and single sign-on at once: both join', { timeout: 30_000 }, async () => {
    const { client, email, session } = await signUpInvited(admin, 'Ivy Invited')
    assert.equal(await link(client, 'linkable', 'ivy'), '/account/connected-accounts?linked=linkable')
    assert.equal((await admin.delete(`/members/${session.user.id}`)).status, 204)
    const inviteToken = (await admin.post('/invites')).body.token
    const browser = createClient()
    const callback = await ssoCallback(browser, 'linkable', { sub: 'ivy' }, `?invite=${inviteToken}`)

    const [byPassword, bySso] = await queuedForUser(session.user.id, [
      () => createClient().post('/auth/sign-in', { email, password: PASSWORD, inviteToken }),
      () => browser.get(callback),
    ])
    assert.equal(byPassword.status, 200, JSON.stringify(byPassword.body))
    assert.equal(byPassword.body.workspace.id, session.workspace.id)
    assert.equal(byPassword.body.role, 'member')
    assert.equal(bySso.location, '/inbox')
    assert.equal((await browser.get('/workspaces')).body.length, 1)
  })

  test('the last way to sign in cannot be removed', async () => {
    const browser = createClient()
    await sso(browser, 'linkable', { sub: 'only-sso', email: uniqueEmail(), email_verified: true })
    const [identity] = (await linkable(browser)).identities
    const refused = await browser.delete(`/account/identities/${identity.id}`)
    assert.equal(refused.body.error.code, 'last_sign_in_method')

    // A password only counts while people may use one.
    await browser.post('/account/password', { newPassword: PASSWORD })
    await admin.patch('/admin/settings', { allowPasswordSignIn: false })
    assert.equal((await browser.delete(`/account/identities/${identity.id}`)).status, 400)
    await admin.patch('/admin/settings', { allowPasswordSignIn: true })
    assert.equal((await browser.delete(`/account/identities/${identity.id}`)).status, 204)
  })

  test('an API token cannot see or change linked sign-ins', async () => {
    const { token } = (await admin.post('/tokens', { name: 'Script' })).body
    const response = await createClient().request('GET', '/account/identities', undefined, { Authorization: `Bearer ${token}` })
    assert.equal(response.status, 403)
  })
})

describe('encrypting client secrets', () => {
  const newKey = () => randomBytes(32).toString('base64')
  function useKeys(current?: string, previous?: string) {
    delete process.env.SPROUT_SECRET_KEY
    delete process.env.SPROUT_SECRET_KEY_PREVIOUS
    if (current) process.env.SPROUT_SECRET_KEY = current
    if (previous) process.env.SPROUT_SECRET_KEY_PREVIOUS = previous
  }
  afterEach(() => useKeys())

  const stored = async (id: string) => (await db.select().from(oidcProviders).where(eq(oidcProviders.id, id)))[0]
  const store = (id: string, values: Partial<typeof oidcProviders.$inferInsert>) =>
    db.update(oidcProviders).set(values).where(eq(oidcProviders.id, id))
  /** The client secret the provider receives when someone signs in. */
  async function secretSentBy(slug: string) {
    const landed = await sso(createClient(), slug, { sub: uniqueEmail(), email: uniqueEmail(), email_verified: true })
    assert.equal(landed, '/inbox')
    return provider.receivedSecret()
  }

  test('without a key, single sign-on works and nothing is encrypted', async () => {
    const { id, slug } = (await addProvider('No key', { clientSecret: 'plain-secret' })).body
    assert.equal(await encryptStoredClientSecrets(), 0)
    assert.equal((await stored(id)).clientSecretEncrypted, null)
    assert.equal(await secretSentBy(slug), 'plain-secret')
  })

  test('secrets from before the key was set are encrypted at startup, once', async () => {
    const { id, slug } = (await addProvider('Existing', { clientSecret: 'existing-secret' })).body
    useKeys(newKey())
    assert.ok((await encryptStoredClientSecrets()) >= 1)
    const { clientSecret, clientSecretEncrypted } = await stored(id)
    // The previous version still reads the plain column during an upgrade.
    assert.equal(clientSecret, 'existing-secret')
    assert.match(clientSecretEncrypted!, /^v1\./)
    assert.ok(!clientSecretEncrypted!.includes('existing-secret'))

    assert.equal(await encryptStoredClientSecrets(), 0)
    assert.equal((await stored(id)).clientSecretEncrypted, clientSecretEncrypted)

    // Only the encrypted copy can give the right answer now.
    await store(id, { clientSecret: 'not-this-one' })
    assert.equal(await secretSentBy(slug), 'existing-secret')
  })

  test('adding a provider or changing its secret writes both copies', async () => {
    useKeys(newKey())
    const { id, slug } = (await addProvider('Both', { clientSecret: 'first-secret' })).body
    const before = await stored(id)
    assert.equal(before.clientSecret, 'first-secret')
    assert.match(before.clientSecretEncrypted!, /^v1\./)

    // Changing something else leaves the secret alone.
    await admin.patch(`/admin/providers/${id}`, { name: 'Both copies' })
    assert.equal((await stored(id)).clientSecretEncrypted, before.clientSecretEncrypted)

    await admin.patch(`/admin/providers/${id}`, { clientSecret: 'second-secret' })
    assert.equal((await stored(id)).clientSecret, 'second-secret')
    assert.equal(await secretSentBy(slug), 'second-secret')

    // Changed while no key is set: the encrypted copy must not linger with the old secret.
    useKeys()
    await admin.patch(`/admin/providers/${id}`, { clientSecret: 'third-secret' })
    assert.equal((await stored(id)).clientSecretEncrypted, null)
  })

  test('changing the key re-encrypts everything, after which the old key is not needed', async () => {
    const [first, second] = [newKey(), newKey()]
    useKeys(first)
    const { id, slug } = (await addProvider('Rotated', { clientSecret: 'rotated-secret' })).body
    await encryptStoredClientSecrets()
    const old = (await stored(id)).clientSecretEncrypted

    useKeys(second, first)
    assert.equal(await secretSentBy(slug), 'rotated-secret')
    assert.ok((await encryptStoredClientSecrets()) >= 1)
    assert.notEqual((await stored(id)).clientSecretEncrypted, old)

    useKeys(second)
    assert.equal(await encryptStoredClientSecrets(), 0)
    await store(id, { clientSecret: 'not-this-one' })
    assert.equal(await secretSentBy(slug), 'rotated-secret')
  })

  test('sign-in keeps working with a lost key or a damaged copy, and startup repairs it', async () => {
    useKeys(newKey())
    const { id, slug } = (await addProvider('Repaired', { clientSecret: 'repaired-secret' })).body
    const other = (await addProvider('Other', { clientSecret: 'other-secret' })).body

    useKeys(newKey())
    assert.equal(await secretSentBy(slug), 'repaired-secret')
    await encryptStoredClientSecrets()

    // Another provider's encrypted secret, copied into this row.
    await store(id, { clientSecretEncrypted: (await stored(other.id)).clientSecretEncrypted })
    assert.equal(await secretSentBy(slug), 'repaired-secret')
    assert.equal(await encryptStoredClientSecrets(), 1)

    // The previous version changed the secret, and only knows the plain column.
    await store(id, { clientSecret: 'newer-secret' })
    assert.equal(await encryptStoredClientSecrets(), 1)
    assert.equal(await secretSentBy(slug), 'newer-secret')
  })

  test('no response contains a client secret, encrypted or not', async () => {
    useKeys(newKey())
    const secret = 'find-me-if-you-can'
    const created = await addProvider('Searched', { clientSecret: secret })
    const address = `/admin/providers/${created.body.id}`
    const responses = [
      created,
      await admin.get('/admin/providers'),
      await admin.patch(address, { clientSecret: secret }),
      await admin.patch(address, {}),
      await admin.post(`${address}/test`),
      await createClient().get('/auth/config'),
      await createClient().get(`/auth/oidc/${created.body.slug}/start`),
    ]
    const encrypted = (await stored(created.body.id)).clientSecretEncrypted!
    for (const response of responses) {
      const text = JSON.stringify(response)
      assert.ok(!text.includes(secret) && !text.includes(encrypted) && !/clientSecret/i.test(text), text)
    }
  })
})
