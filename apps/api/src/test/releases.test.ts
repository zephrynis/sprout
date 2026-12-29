/** Looking for new releases of Sprout, and telling administrators. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { type Client, closeDatabase, createClient, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { instanceSettings } = await import('../db/schema.ts')
const { checkForRelease, isNewer, newRelease, parseVersion } = await import('../releases.ts')

let admin: Client
let member: Client

before(async () => {
  // The first account administers the installation.
  admin = (await signUpOwner('Ada')).client
  member = (await signUpInvited(admin, 'Ben')).client
})
beforeEach(async () => {
  await db.delete(instanceSettings)
})
after(closeDatabase)

/** GitHub, with this as its latest release. */
const latest = (tag: string) => async () => ({ status: 200, body: Buffer.from(JSON.stringify({ tag_name: tag })) })
const noRelease = async () => ({ status: 404, body: Buffer.from('{}') })
const unexpected = async () => assert.fail('GitHub was asked.')
const aDayLater = () => db.update(instanceSettings).set({ releasesCheckedAt: new Date(Date.now() - 25 * 60 * 60_000) })

/** What an installation of this version is told after each of these was the latest release, a day apart. */
async function toldAfter(running: string, ...answers: Parameters<typeof checkForRelease>[0][]) {
  const told: (string | null)[] = []
  for (const answer of answers) {
    await aDayLater()
    assert.equal(await checkForRelease(answer), true)
    told.push((await newRelease(running))?.version ?? null)
  }
  return told
}

test('versions are compared by their numbers', () => {
  const newer = (a: string, b: string) => isNewer(parseVersion(a)!, parseVersion(b)!)
  assert.deepEqual([newer('v0.10.0', '0.9.9'), newer('1.0.0', '0.9.9'), newer('1.2.3', '1.2.3'), newer('1.2.3', '1.3.0')], [true, true, false, false])
  assert.deepEqual([newer('1.2.0', '1.2.0-rc.1'), newer('1.2.0-rc.1', '1.2.0')], [true, false])
  for (const other of ['', 'main', 'sha-1234567', 'pr-5', '1.2', 'v1']) assert.equal(parseVersion(other), null, other)
})

describe('an installation that knows its version', () => {
  test('hears of a newer release until it is updated', async () => {
    assert.equal(await newRelease('0.1.0'), null)
    await checkForRelease(latest('v0.2.0'))
    assert.deepEqual(await newRelease('0.1.0'), { version: '0.2.0', url: 'https://github.com/zephrynis/sprout/releases/tag/v0.2.0' })
    assert.deepEqual([await newRelease('0.2.0'), await newRelease('0.3.0')], [null, null])
  })

  test('hears of no release that is withdrawn, a prerelease or no version', async () => {
    assert.deepEqual(await toldAfter('0.1.0', latest('v0.2.0'), noRelease, latest('v0.3.0-rc.1'), latest('nightly')), ['0.2.0', null, null, null])
  })
})

describe('an installation that does not know its version', () => {
  test('only hears of releases that come out after its first check', async () => {
    assert.deepEqual(await toldAfter('main', latest('v0.2.0'), latest('v0.2.0'), latest('v0.3.0'), latest('v0.3.0')), [null, null, '0.3.0', '0.3.0'])
  })

  test('hears of the very first one', async () => {
    assert.deepEqual(await toldAfter('', noRelease, latest('v0.1.0')), [null, '0.1.0'])
  })

  test('hears of no older one that takes the place of a newer', async () => {
    assert.deepEqual(await toldAfter('', latest('v0.2.0'), latest('v0.3.0'), latest('v0.2.0')), [null, '0.3.0', null])
  })
})

describe('asking GitHub', () => {
  test('happens once a day, and again soon after a failure', async () => {
    await assert.rejects(checkForRelease(async () => ({ status: 403, body: Buffer.from('') })), /status 403/)
    assert.equal(await checkForRelease(latest('v0.2.0')), true)
    assert.equal(await checkForRelease(unexpected), false)
  })

  test('does not happen twice at the same time', async () => {
    const asked = await Promise.all([checkForRelease(latest('v0.2.0')), checkForRelease(latest('v0.2.0'))])
    assert.deepEqual(asked.sort(), [false, true])
  })
})

test('only administrators are told, and can turn it off', async () => {
  await checkForRelease(noRelease)
  await aDayLater()
  await checkForRelease(latest('v0.2.0'))
  assert.equal((await admin.get('/admin/release')).body.release.version, '0.2.0')
  assert.deepEqual([(await member.get('/admin/release')).status, (await createClient().get('/admin/release')).status], [403, 401])

  assert.equal((await member.patch('/admin/settings', { checkForReleases: false })).status, 403)
  assert.equal((await admin.patch('/admin/settings', { checkForReleases: false })).body.checkForReleases, false)
  assert.deepEqual((await admin.get('/admin/release')).body, { release: null })
  await aDayLater()
  assert.equal(await checkForRelease(unexpected), false)
})
