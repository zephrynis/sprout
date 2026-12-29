/** Reading pull requests through Sprout: lists, pages, issue links and reviewed marks. */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import type { CodeHostStandIn } from './code-host.ts'
import { type Client, closeDatabase, createClient, createTeam, signUpOwner } from './helpers.ts'
import { comment, newSha, pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, connectAccount, pullRow, setUp, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { pullRequests } = await import('../db/schema.ts')
const { closingKeys, mentionedKeys } = await import('../pulls/links.ts')
const { forgetPages } = await import('../pulls/pages-cache.ts')

let setup: Setup
let host: CodeHostStandIn
let owner: Client
let member: Client
let outsider: Client

before(async () => {
  const admin = (await signUpOwner('Admin')).client
  setup = await setUp('github', admin)
  ;({ host, owner } = setup)
  ;({ client: member } = await addMember(setup, 'Mem'))
  outsider = (await signUpOwner('Outsider')).client
  const team = await createTeam(owner)
  for (const title of ['One', 'Two', 'Three']) await owner.post('/issues', { teamId: team.id, title })
  // The same key means another issue in another workspace.
  const other = await createTeam(outsider)
  await outsider.post('/issues', { teamId: other.id, title: 'Elsewhere' })
})
after(async () => {
  await host.stop()
  await closeDatabase()
})

const touch = (number: number, changes: object) => Object.assign(host.state.pulls.find((one) => one.number === number)!, changes, { updated: new Date().toISOString() })
const idOf = async (number: number) => (await pullRow(setup, number)).id
const linked = async (number: number) => (await member.get(`/pull-requests/${await idOf(number)}`)).body.issues.map((issue: any) => issue.key)

describe('links to issues', () => {
  test('keys are found in titles, branches and descriptions, but not in code', () => {
    const keys = (title: string, sourceBranch = '', description = '') => mentionedKeys({ title, sourceBranch, description })
    assert.deepEqual(keys('Fix eng-142 and ENG-7'), ['ENG-142', 'ENG-7'])
    assert.deepEqual(keys('x', 'zeph/spr-18-pull-requests'), ['SPR-18'])
    assert.deepEqual(keys('x', '', 'Part of ENG-1.\n\nUses utf-8 and `ENG-2`.\n```\nENG-3\n```\n~~~\nENG-4\n~~~\n<!-- ENG-5 --> (ENG-6) `<!--` ENG-7'), ['ENG-1', 'ENG-6', 'ENG-7'])
    assert.deepEqual(keys('XENG-1x ENG-0 ENG-01 A-1'), [])
    assert.equal(keys(Array.from({ length: 200 }, (_, n) => `ENG-${n + 1}`).join(' ')).length, 50)
  })

  test('the keys it closes come after a word for it', () => {
    assert.deepEqual(closingKeys('Closes ENG-1. fixed: ENG-2\nRESOLVES ENG-3, about ENG-4'), ['ENG-1', 'ENG-2', 'ENG-3'])
    assert.deepEqual(closingKeys('Fixes ENG-1, ENG-2, and ENG-3 and ENG-4 but not ENG-5'), ['ENG-1', 'ENG-2', 'ENG-3', 'ENG-4'])
    assert.deepEqual(closingKeys('Closes [ENG-1], [ENG-2](https://example.com/x) and [ENG-3]'), ['ENG-1', 'ENG-2', 'ENG-3'])
    assert.deepEqual(closingKeys('Fixes utf-8. Discloses ENG-1, pre-fix ENG-2, fixing ENG-3, closes#ENG-4, closes ENG-5x. ## Fix\n\nENG-8 `closes ENG-6` <!-- closes ENG-7 -->'), [])
  })

  test('a description made to be slow is not', () => {
    const runs = Array.from({ length: 1400 }, (_, n) => '`'.repeat(n + 1)).join(' ')
    const started = performance.now()
    for (const text of [runs, 'x' + '`'.repeat(60_000) + ' y', '<!-- '.repeat(12_000), 'closes ENG-1, '.repeat(4000), 'closes ['.repeat(8000), 'closes' + ' '.repeat(60_000)]) closingKeys(text)
    assert.ok(performance.now() - started < 1000)
  })

  test('mentioning, editing and removing', async () => {
    host.state.pulls.push(
      pull({ repoId: 1, number: 1, author: ada, title: 'Fix eng-1', body: 'Also ENG-2 and ENG-99' }),
      pull({ repoId: 1, number: 2, author: ben, title: 'Unrelated', requested: [ada] }),
    )
    await sync(setup)
    assert.deepEqual(await linked(1), ['ENG-1', 'ENG-2'])
    const issue = (await member.get('/issues/ENG-1')).body
    assert.deepEqual([issue.pullRequests[0].number, issue.pullRequests[0].state, issue.pullRequests[0].repository], [1, 'open', 'acme/website'])
    assert.deepEqual((await outsider.get('/issues/ENG-1')).body.pullRequests, [])

    touch(1, { body: 'Only ENG-3' })
    await sync(setup)
    assert.deepEqual(await linked(1), ['ENG-1', 'ENG-3'])

    // Removed by hand stays removed; linked by hand stays linked.
    const id = await idOf(1)
    assert.deepEqual((await member.delete(`/pull-requests/${id}/issues/ENG-1`)).body.issues.map((one: any) => one.key), ['ENG-3'])
    assert.equal((await member.delete(`/pull-requests/${id}/issues/ENG-1`)).status, 404)
    await member.request('PUT', `/pull-requests/${id}/issues/eng-2`)
    touch(1, { title: 'Still about ENG-1', body: '' })
    await sync(setup)
    assert.deepEqual(await linked(1), ['ENG-2'])
    await member.request('PUT', `/pull-requests/${id}/issues/ENG-1`)
    assert.deepEqual(await linked(1), ['ENG-1', 'ENG-2'])
    assert.equal((await member.request('PUT', `/pull-requests/${id}/issues/ENG-99`)).status, 404)
  })
})

describe('reading', () => {
  test('nobody outside the workspace can reach one, whatever they ask for', async () => {
    const id = await idOf(1)
    for (const path of ['', '/conversation', '/checks', '/files', '/files/contents?path=src/greet.ts']) {
      assert.equal((await outsider.get(`/pull-requests/${id}${path}`)).status, 404, path)
      assert.equal((await createClient().get(`/pull-requests/${id}${path}`)).status, 401, path)
    }
    assert.equal((await outsider.post(`/pull-requests/${id}/sync`)).status, 404)
    assert.equal((await outsider.request('PUT', `/pull-requests/${id}/issues/ENG-1`)).status, 404)
    assert.equal((await outsider.request('PUT', `/pull-requests/${id}/reviewed`, { path: 'a', hash: '0'.repeat(32), reviewed: true })).status, 404)
    assert.deepEqual((await outsider.get('/pull-requests')).body.pullRequests, [])
    assert.equal((await outsider.get(`/pull-requests/find?url=${encodeURIComponent((await pullRow(setup, 1)).url!)}`)).status, 404)
  })

  test('"To review" and "Created" need to know who you are', async () => {
    const numbers = async (client: Client, view: string) => (await client.get(`/pull-requests?view=${view}`)).body.pullRequests.map((one: any) => one.number).sort()
    assert.deepEqual((await member.get('/pull-requests?view=review')).body, { hasAccount: false, pullRequests: [], truncated: false })
    assert.deepEqual((await member.get('/pull-requests/account')).body, { hasAccount: false, accounts: [] })
    assert.equal((await createClient().get('/pull-requests/account')).status, 401)
    await connectAccount(setup, member, ada)
    assert.deepEqual((await member.get('/pull-requests/account')).body, { hasAccount: true, accounts: [{ integrationId: setup.integrationId, accountId: String(ada.id) }] })
    assert.deepEqual((await owner.get('/pull-requests/account')).body, { hasAccount: false, accounts: [] })
    assert.deepEqual(await numbers(member, 'review'), [2])
    assert.deepEqual(await numbers(member, 'created'), [1])
    assert.deepEqual(await numbers(member, 'all'), [1, 2])
    assert.deepEqual((await member.get('/pull-requests?state=merged,closed')).body.pullRequests, [])
    assert.equal((await member.get('/pull-requests?state=nonsense')).status, 400)
  })

  test('one is found by its address, or that of a page of it', async () => {
    const { id, url } = await pullRow(setup, 1)
    for (const address of [url!, `${url}/files`, `${url}/#issuecomment-1`, `${url}?w=1`]) {
      assert.deepEqual((await member.get(`/pull-requests/find?url=${encodeURIComponent(address)}`)).body, { id })
    }
    assert.equal((await member.get(`/pull-requests/find?url=${encodeURIComponent(`${url}9`)}`)).status, 404)
  })

  test('the page comes live from the host, and is kept for a moment', async () => {
    const id = await idOf(1)
    host.state.pulls[0].comments.push(comment(ben, '<script>alert(1)</script>'))
    host.state.requests = []
    const [first] = await Promise.all([member.get(`/pull-requests/${id}/conversation`), member.get(`/pull-requests/${id}/conversation`), owner.get(`/pull-requests/${id}/conversation`)])
    // Passed on as text; showing it safely is up to the page.
    assert.equal(first.body.comments[0].body, '<script>alert(1)</script>')
    assert.equal(host.state.requests.filter(({ path }) => path.endsWith('/issues/1/comments')).length, 1)
    forgetPages(id)
    await member.get(`/pull-requests/${id}/conversation`)
    assert.equal(host.state.requests.filter(({ path }) => path.endsWith('/issues/1/comments')).length, 2)
  })

  test('a host that is down says so without breaking the saved page', async () => {
    const id = await idOf(2)
    host.state.outage = 503
    assert.equal((await member.get(`/pull-requests/${id}/files`)).status, 502)
    assert.equal((await member.get(`/pull-requests/${id}`)).status, 200)
    host.state.outage = null
    assert.equal((await member.get(`/pull-requests/${id}/files`)).status, 200)
  })

  test('finished ones are read in full when someone opens them', async () => {
    host.state.pulls.push(pull({ repoId: 1, number: 9, author: ben, state: 'closed', merged: true, endedBy: ben, updated: new Date().toISOString() }))
    await sync(setup)
    await db.update(pullRequests).set({ syncedAt: null, additions: null }).where(eq(pullRequests.id, await idOf(9)))
    assert.equal((await member.get(`/pull-requests/${await idOf(9)}`)).body.additions, 4)
  })
})

describe('files and reviewed marks', () => {
  test('a mark is yours, and ends when the file changes', async () => {
    const id = await idOf(1)
    const files = async (client = member) => (await client.get(`/pull-requests/${id}/files`)).body
    const before = await files()
    assert.deepEqual(before.files.map((file: any) => [file.path, file.category, file.reviewed]), [['src/greet.ts', 'implementation', false], ['src/greet.test.ts', 'tests', false]])
    for (const file of before.files) {
      assert.equal((await member.request('PUT', `/pull-requests/${id}/reviewed`, { path: file.path, hash: file.hash, reviewed: true })).status, 204)
    }
    assert.deepEqual((await files()).files.map((file: any) => file.reviewed), [true, true])
    assert.deepEqual((await files(owner)).files.map((file: any) => file.reviewed), [false, false])

    const [changed] = host.state.pulls[0].files
    changed.patch = changed.patch!.replace('Ada', 'Grace')
    touch(1, { sha: newSha() })
    await sync(setup)
    assert.deepEqual((await files()).files.map((file: any) => file.reviewed), [false, true])
    await member.request('PUT', `/pull-requests/${id}/reviewed`, { path: 'src/greet.test.ts', hash: before.files[1].hash, reviewed: false })
    assert.deepEqual((await files()).files.map((file: any) => file.reviewed), [false, false])
  })

  test('only files it changes can be read in full, at the commit shown', async () => {
    const id = await idOf(1)
    const { sha } = host.state.pulls[0]
    const read = (path: string, at = sha) => member.get(`/pull-requests/${id}/files/contents?path=${encodeURIComponent(path)}&sha=${at}`)
    assert.match((await read('src/greet.ts')).body.contents, /const name/)
    for (const path of ['.env', '../secrets', 'src/../src/greet.ts', '']) assert.equal((await read(path)).status, 404, path)
    assert.equal((await read('src/greet.ts', 'main')).status, 404)
  })

  test('changes are never paired with the wrong commit', async () => {
    const id = await idOf(1)
    forgetPages(id)
    let pushed = 0
    host.state.beforeAnswer = async (path) => {
      if (path.endsWith('/pulls/1/files') && pushed++ === 0) host.state.pulls[0].sha = newSha()
    }
    const { headSha } = (await member.get(`/pull-requests/${id}/files`)).body
    host.state.beforeAnswer = null
    assert.equal(headSha, host.state.pulls[0].sha)
    assert.equal(pushed, 2, 'read again after the push')
  })

  test('an API token can read but not mark', async () => {
    const { token } = (await member.post('/tokens', { name: 'Script' })).body
    const headers = { Authorization: `Bearer ${token}` }
    const id = await idOf(1)
    assert.equal((await createClient().request('GET', `/pull-requests/${id}`, undefined, headers)).status, 200)
    assert.equal((await createClient().request('PUT', `/pull-requests/${id}/reviewed`, { path: 'a', hash: '0'.repeat(32), reviewed: true }, headers)).status, 403)
  })
})
