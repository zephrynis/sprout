/** Reading the changes of a pull request: all of them, of one state only, and what happens when the host says no. */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import type { CodeHostStandIn } from './code-host.ts'
import { type Client, closeDatabase, signUpOwner } from './helpers.ts'
import { newPullState, newSha, pull } from './pull-request-host.ts'
import { type Setup, addMember, ben, pullRow, setUp, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { pullRequests, syncJobs } = await import('../db/schema.ts')
const { forgetPages } = await import('../pulls/pages-cache.ts')

let setup: Setup
let host: CodeHostStandIn
let member: Client

before(async () => {
  setup = await setUp('github', (await signUpOwner('Admin')).client)
  host = setup.host
  ;({ client: member } = await addMember(setup, 'Mem'))
})
after(async () => {
  await host.stop()
  await closeDatabase()
})

/** One pull request Sprout knows, with nothing of it kept in memory. */
async function opened() {
  Object.assign(host.state, newPullState(), { outage: null, refusal: null, beforeAnswer: null })
  const now = new Date().toISOString()
  const one = pull({ repoId: 1, number: 1, author: ben, title: 'One', created: now, updated: now })
  host.state.pulls.push(one)
  await db.delete(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
  await sync(setup)
  const { id } = await pullRow(setup, 1)
  host.state.requests = []
  return { id, one, url: `/pull-requests/${id}` }
}

const files = (count: number) => Array.from({ length: count }, (_, n) => ({ path: `src/${n}.ts`, status: 'modified' as const, patch: `@@ -1 +1 @@\n-${n}\n+${n + 1}` }))

describe('reading many files', () => {
  /** How many requests for pages of files were on their way at the same time. */
  function watch() {
    const seen = { now: 0, most: 0, pages: 0 }
    host.state.beforeAnswer = async (path) => {
      if (!path.endsWith('/pulls/1/files')) return
      seen.pages++
      seen.most = Math.max(seen.most, ++seen.now)
      await new Promise((resolve) => setTimeout(resolve, 40))
      seen.now--
    }
    return seen
  }

  test('the pages are asked for together, and the commit is confirmed before and after', async () => {
    const { one, url } = await opened()
    Object.assign(one, { files: files(120), sha: newSha(), updated: new Date().toISOString() })
    await sync(setup)
    host.state.requests = []
    const seen = watch()
    const { body } = await member.get(`${url}/files`)
    assert.deepEqual(body.files.map(({ path }: any) => path), one.files.map(({ path }) => path))
    assert.deepEqual([seen.most, seen.pages], [3, 3])
    for (const at of [0, -1]) assert.match(host.state.requests.at(at)!.path, /\/pulls\/1$/)
    assert.equal(host.state.requests.length, 5)
  })

  test('a single page costs one request to confirm', async () => {
    const { url } = await opened()
    assert.equal((await member.get(`${url}/files`)).status, 200)
    assert.deepEqual(host.state.requests.map(({ path }) => path.replace(/.*\/pulls/, '')), ['/1/files', '/1'])
  })

  /** Acts out something that happens before the second page is answered, and is over before the third. */
  function meanwhile(begin: () => void, end: () => void) {
    let asked = 0
    host.state.beforeAnswer = async (path) => {
      if (!path.endsWith('/pulls/1/files')) return
      asked++
      if (asked === 2) begin()
      if (asked === 3) end()
    }
  }
  const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()
  const others = files(120).map((file) => ({ ...file, path: `other/${file.path}` }))

  test('commits pushed and taken back while they are being read are noticed', async () => {
    const { one, url } = await opened()
    const [mine, sha] = [files(120), newSha()]
    Object.assign(one, { files: mine, sha, updated: later(1) })
    await sync(setup)
    meanwhile(
      () => Object.assign(one, { files: others, sha: newSha(), updated: later(2) }),
      () => Object.assign(one, { files: mine, sha, updated: later(3) }),
    )
    const { body } = await member.get(`${url}/files`)
    assert.equal(body.headSha, sha)
    assert.deepEqual(body.files.map(({ path }: any) => path), mine.map(({ path }) => path))
  })

  test('so is another target branch, or one that moved on, with the same commit', async () => {
    for (const change of [{ target: 'next', updated: later(9) }, { base: newSha() }]) {
      const { one, url } = await opened()
      Object.assign(one, { files: files(120), sha: newSha(), updated: later(1) })
      await sync(setup)
      meanwhile(() => Object.assign(one, change, { files: others }), () => {})
      const { body } = await member.get(`${url}/files`)
      assert.deepEqual(body.files.map(({ path }: any) => path), others.map(({ path }) => path), Object.keys(change)[0])
    }
  })

  test('lines counted in the background are never from two states', async () => {
    const { one } = await opened()
    // As many files, with twice the lines.
    const longer = files(120).map((file, n) => ({ ...file, patch: `@@ -1 +1,2 @@\n-${n}\n+a\n+b` }))
    Object.assign(one, { files: files(120), sha: newSha(), updated: later(1) })
    meanwhile(() => Object.assign(one, { files: longer, sha: newSha(), updated: later(2) }), () => {})
    await sync(setup)
    const row = await pullRow(setup, 1)
    assert.deepEqual([row.headSha, row.coreAdditions, row.coreDeletions], [one.sha, 240, 120])
  })

  test('one that keeps changing is saved without counts, and read again later', async () => {
    const { one } = await opened()
    Object.assign(one, { files: files(60), sha: newSha(), updated: later(1) })
    let changes = 1
    host.state.beforeAnswer = async (path) => {
      if (path.endsWith('/pulls/1/files')) Object.assign(one, { sha: newSha(), updated: later(++changes) })
    }
    await sync(setup)
    assert.equal((await pullRow(setup, 1)).coreAdditions, null)
    const jobs = await db.select().from(syncJobs).where(eq(syncJobs.repositoryId, setup.repositoryId))
    assert.deepEqual(jobs.map(({ number }) => number), [1])
    assert.ok(jobs[0].runAt.getTime() > Date.now() + 10_000)
    host.state.beforeAnswer = null
    await db.update(syncJobs).set({ runAt: new Date() }).where(eq(syncJobs.repositoryId, setup.repositoryId))
    await sync(setup)
    assert.equal((await pullRow(setup, 1)).coreAdditions, 60)
  })

  test('a push while they are being read is noticed, and all are read again', async () => {
    const { one, url } = await opened()
    Object.assign(one, { files: files(120), sha: newSha(), updated: new Date().toISOString() })
    await sync(setup)
    let isPushed = false
    host.state.beforeAnswer = async (path) => {
      if (!path.endsWith('/pulls/1/files') || isPushed) return
      isPushed = true
      Object.assign(one, { files: files(60), sha: newSha() })
    }
    const { body } = await member.get(`${url}/files`)
    assert.deepEqual([body.headSha, body.files.length], [one.sha, 60])
  })

  test('nothing is left out when there are more than expected, nor invented when there are fewer', async () => {
    for (const [expected, actual] of [[1, 130], [100, 130], [400, 70], [400, 0]]) {
      const { one, url } = await opened()
      one.files = files(actual)
      await db.update(pullRequests).set({ changedFiles: expected })
      assert.equal((await member.get(`${url}/files`)).body.files.length, actual, `${expected} expected, ${actual} there`)
    }
  })

  test('a very large one is read a few pages at a time', async () => {
    const { one, url } = await opened()
    one.files = files(700)
    await db.update(pullRequests).set({ changedFiles: 700 })
    const seen = watch()
    assert.equal((await member.get(`${url}/files`)).body.files.length, 700)
    assert.equal(seen.most, 6)
  })
})

test('lines are counted again for another target branch with the same commit', async () => {
  const { one } = await opened()
  const lines = (count: number) => [{ path: 'src/a.ts', status: 'modified' as const, patch: `@@ -1 +1,${count} @@\n-0\n${Array.from({ length: count }, (_, n) => `+${n}`).join('\n')}` }]
  const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()
  Object.assign(one, { files: lines(2), sha: newSha(), updated: at(1) })
  await sync(setup)
  const before = await pullRow(setup, 1)
  assert.deepEqual([before.coreAdditions, before.coreDeletions], [2, 1])

  Object.assign(one, { target: 'next', files: lines(5), updated: at(2) })
  await sync(setup)
  const after = await pullRow(setup, 1)
  assert.deepEqual([after.headSha, after.targetBranch, after.coreAdditions, after.coreDeletions], [before.headSha, 'next', 5, 1])
  // Nobody pushed anything.
  assert.deepEqual(after.pushedAt, before.pushedAt)

  // If they cannot be counted this time, the old ones do not stay as if they were right.
  Object.assign(one, { target: 'main', files: lines(3), updated: at(3) })
  let changes = 3
  host.state.beforeAnswer = async (path) => {
    if (path.endsWith('/pulls/1/files')) one.updated = at(++changes)
  }
  await sync(setup)
  const unsure = await pullRow(setup, 1)
  assert.deepEqual([unsure.targetBranch, unsure.coreAdditions, unsure.coreDeletions], ['main', null, null])
})

test('a clear no is told apart from being out of reach, for each part on its own', async () => {
  const { id, url } = await opened()
  const read = async (part: string) => {
    const { status, body } = await member.get(`${url}/${part}`)
    return [status, body.error?.code]
  }
  const isFiles = (path: string) => path.endsWith('/pulls/1/files')
  for (const [refusal, expected] of [[403, [502, 'refused']], [404, [404, 'gone']]] as const) {
    host.state.refusal = (path) => (isFiles(path) ? refusal : null)
    assert.deepEqual(await read('files'), expected)
    assert.deepEqual(await read('conversation'), [200, undefined])
    forgetPages(id)
  }
  host.state.refusal = null
  host.state.outage = 503
  assert.deepEqual(await read('files'), [502, 'provider_failed'])
  host.state.outage = null
  assert.deepEqual(await read('files'), [200, undefined])
})

test('after one page fails, none of the others is still being asked for', async () => {
  const { one, url } = await opened()
  one.files = files(300)
  await db.update(pullRequests).set({ changedFiles: 300 })
  let [now, asked] = [0, 0]
  host.state.beforeAnswer = async (path) => {
    if (!path.endsWith('/pulls/1/files')) return
    now++
    // The first to arrive is refused at once, the others take a while.
    if (asked++ > 0) await new Promise((resolve) => setTimeout(resolve, 100))
    now--
  }
  let refused = 0
  host.state.refusal = (path) => (path.endsWith('/pulls/1/files') && refused++ === 0 ? 404 : null)
  assert.equal((await member.get(`${url}/files`)).status, 404)
  assert.deepEqual([now, asked], [0, 6])
})
