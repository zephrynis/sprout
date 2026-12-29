/** Telling administrators of new releases of Sprout. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { type Client, closeDatabase, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { instanceSettings, notifications, releases } = await import('../db/schema.ts')
const { checkForRelease, isNewer, parseVersion } = await import('../releases.ts')

let admin: Client
let member: Client

before(async () => {
  // The first account administers the installation.
  admin = (await signUpOwner('Ada')).client
  member = (await signUpInvited(admin, 'Ben')).client
})
beforeEach(async () => {
  await db.delete(releases)
  await db.delete(instanceSettings)
})
after(closeDatabase)

/** GitHub, with this as its latest release. */
const latest = (tag: string) => async () => ({ status: 200, body: Buffer.from(JSON.stringify({ tag_name: tag })) })
const noRelease = async () => ({ status: 404, body: Buffer.from('{}') })
const unexpected = async () => assert.fail('GitHub was asked.')
const aDayLater = () => db.update(instanceSettings).set({ releasesCheckedAt: new Date(Date.now() - 25 * 60 * 60_000) })
const inbox = async (client: Client) => (await client.get('/notifications?include=releases')).body as { type: string; read: boolean; release: { version: string; url: string } }[]
const versions = async (client: Client) => (await inbox(client)).map(({ release }) => release.version)

test('versions are compared by their numbers', () => {
  const newer = (a: string, b: string) => isNewer(parseVersion(a)!, parseVersion(b)!)
  assert.deepEqual([newer('v0.10.0', '0.9.9'), newer('1.0.0', '0.9.9'), newer('1.2.3', '1.2.3'), newer('1.2.3', '1.3.0')], [true, true, false, false])
  assert.deepEqual([newer('1.2.0', '1.2.0-rc.1'), newer('1.2.0-rc.1', '1.2.0')], [true, false])
  for (const other of ['', 'main', 'sha-1234567', 'pr-5', '1.2', 'v1']) assert.equal(parseVersion(other), null, other)
})

describe('a new release', () => {
  test('is news to administrators only, once', async () => {
    assert.equal(await checkForRelease(latest('v0.2.0'), '0.1.0'), 1)
    const [notice, ...others] = await inbox(admin)
    assert.deepEqual(
      [notice.type, notice.read, notice.release, others],
      ['release', false, { version: '0.2.0', url: 'https://github.com/zephrynis/sprout/releases/tag/v0.2.0' }, []],
    )
    assert.deepEqual(await inbox(member), [])
    // The web app reads its inbox from its copy of the workspace.
    const { user, workspace } = (await admin.get('/auth/session')).body
    const { rows } = (await admin.request('GET', '/sync/bootstrap', undefined, { 'X-Sprout-Viewer': `${user.id}.${workspace.id}` })).body
    assert.deepEqual(rows.notification.map(({ type, release }: any) => ({ type, release })), [{ type: 'release', release: notice.release }])
    // Clients that do not say they expect these do not get them.
    assert.deepEqual((await admin.get('/notifications')).body, [])

    await aDayLater()
    assert.equal(await checkForRelease(latest('v0.2.0'), '0.1.0'), 0)
    await aDayLater()
    assert.equal(await checkForRelease(latest('v0.3.0'), '0.1.0'), 1)
    assert.deepEqual((await versions(admin)).sort(), ['0.2.0', '0.3.0'])
  })

  test('is told in one workspace, the one they used last', async () => {
    const home = (await admin.get('/auth/session')).body.workspace.id
    const { client: other } = await signUpOwner('Cleo', 'Second')
    const { token } = (await other.post('/invites')).body
    assert.equal((await admin.post('/invites/accept', { token })).status, 200)
    const current = (await admin.get('/auth/session')).body.workspace.id
    assert.notEqual(current, home)
    assert.equal(await checkForRelease(latest('v0.2.0'), '0.1.0'), 1)
    assert.deepEqual((await db.select().from(notifications)).map(({ workspaceId }) => workspaceId), [current])
  })

  test('is no news to an installation that runs it, or a newer one', async () => {
    assert.equal(await checkForRelease(latest('v0.2.0'), '0.2.0'), 0)
    await aDayLater()
    assert.equal(await checkForRelease(latest('v0.3.0'), '0.4.0'), 0)
    assert.deepEqual(await inbox(admin), [])
  })

  test('is only told of when it comes out after the first check, where the version is not known', async () => {
    assert.equal(await checkForRelease(latest('v0.2.0'), 'main'), 0)
    await aDayLater()
    assert.equal(await checkForRelease(latest('v0.3.0'), 'main'), 1)
    assert.deepEqual(await versions(admin), ['0.3.0'])
  })

  test('is told of when it is the very first one', async () => {
    assert.equal(await checkForRelease(noRelease, ''), 0)
    await aDayLater()
    assert.equal(await checkForRelease(latest('v0.1.0'), ''), 1)
  })

  test('is not told of when it is a fix for an older version, or no version', async () => {
    assert.equal(await checkForRelease(latest('v0.3.0'), '0.1.0'), 1)
    for (const tag of ['v0.2.9', 'nightly', 'v0.4.0-rc.1']) {
      await aDayLater()
      assert.equal(await checkForRelease(latest(tag), '0.1.0'), 0, tag)
    }
    assert.deepEqual(await versions(admin), ['0.3.0'])
  })
})

describe('asking GitHub', () => {
  test('happens once a day, and again soon after a failure', async () => {
    await assert.rejects(checkForRelease(async () => ({ status: 403, body: Buffer.from('') }), '0.1.0'), /status 403/)
    assert.equal(await checkForRelease(latest('v0.2.0'), '0.1.0'), 1)
    assert.equal(await checkForRelease(unexpected, '0.1.0'), null)
  })

  test('does not happen twice at the same time', async () => {
    const told = await Promise.all([checkForRelease(latest('v0.2.0'), '0.1.0'), checkForRelease(latest('v0.2.0'), '0.1.0')])
    assert.deepEqual(told.filter((count) => count === 1).length, 1)
    assert.deepEqual(await versions(admin), ['0.2.0'])
  })

  test('can be turned off by an administrator', async () => {
    assert.equal((await admin.get('/admin/settings')).body.checkForReleases, true)
    assert.equal((await admin.patch('/admin/settings', { checkForReleases: false })).body.checkForReleases, false)
    assert.equal(await checkForRelease(unexpected, '0.1.0'), null)
    assert.equal((await member.patch('/admin/settings', { checkForReleases: true })).status, 403)
  })
})
