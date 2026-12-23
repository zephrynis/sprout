/** The last known copy of a pull request: who may see it, for how long, and what never relies on it. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import type { CodeHostStandIn } from './code-host.ts'
import { type Client, closeDatabase, signUpOwner } from './helpers.ts'
import { comment, newPullState, newSha, pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, connectAccount, pullRow, reader, setUp, showRepository, sync } from './pull-request-setup.ts'

const { db, pool } = await import('../db/client.ts')
const { connections, integrations, pullRequests, repositories, syncJobs } = await import('../db/schema.ts')
const { ProviderError } = await import('../connections/client.ts')
const { keptPage, pagesForTests } = await import('../pulls/pages-cache.ts')

const MINUTE = 60_000
const SECRET_WORDS = 'words that only belong in memory'

let admin: Client
let setup: Setup
let host: CodeHostStandIn
let owner: Client
let member: Client

before(async () => {
  admin = (await signUpOwner('Admin')).client
  setup = await setUp('github', admin)
  ;({ host, owner } = setup)
  ;({ client: member } = await addMember(setup, 'Mem'))
})
after(async () => {
  await host.stop()
  await closeDatabase()
})

/** One pull request that someone has opened, long enough ago for its copy to be an old one. */
async function opened(on = setup, by = member) {
  pagesForTests.clear()
  Object.assign(on.host.state, newPullState(), { outage: null, beforeAnswer: null })
  const now = new Date().toISOString()
  const one = pull({ repoId: 1, number: 1, author: ben, title: 'One', body: SECRET_WORDS, created: now, updated: now })
  on.host.state.pulls.push(one)
  await db.delete(pullRequests).where(eq(pullRequests.repositoryId, on.repositoryId))
  await sync(on)
  const { id } = await pullRow(on, 1)
  assert.equal((await by.get(`/pull-requests/${id}/files`)).status, 200)
  assert.equal((await by.get(`/pull-requests/${id}/conversation`)).body.asOf, null)
  pagesForTests.age(5 * MINUTE)
  on.host.state.requests = []
  return { id, one, url: `/pull-requests/${id}` }
}
/** Lets a reading in the background end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

describe('showing the last known copy', () => {
  test('it comes at once and says from when it is, and the next answer is what is there now', async () => {
    const { one, url } = await opened()
    one.comments.push(comment(ben, 'New since'))
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    host.state.beforeAnswer = () => held
    const first = (await member.get(`${url}/conversation?last=1`)).body
    assert.equal(first.description, SECRET_WORDS)
    assert.deepEqual(first.comments, [])
    assert.ok(Date.now() - new Date(first.asOf).getTime() >= 5 * MINUTE)
    // Joins the reading that has already begun.
    const second = member.get(`${url}/conversation`)
    release()
    const { asOf, comments } = (await second).body
    assert.deepEqual([asOf, comments.map(({ body }: any) => body)], [null, ['New since']])
    assert.equal(host.state.requests.filter(({ path }) => path.endsWith('/issues/1/comments')).length, 1)
  })

  test('nobody gets an old copy without asking for one', async () => {
    const { one, url } = await opened()
    one.body = 'Edited'
    const { asOf, description } = (await member.get(`${url}/conversation`)).body
    assert.deepEqual([asOf, description], [null, 'Edited'])
  })

  test('after a change is noticed, what is kept is only a last known copy', async () => {
    const { one, id, url } = await opened()
    await member.get(`${url}/conversation`)
    Object.assign(one, { body: 'Edited', updated: new Date().toISOString() })
    await sync(setup)
    assert.equal((await pullRow(setup, 1)).id, id)
    assert.notEqual((await member.get(`${url}/conversation?last=1`)).body.asOf, null)
    assert.equal((await member.get(`${url}/conversation`)).body.description, 'Edited')
  })

  test('a reading that began before a change does not count as the newest', async () => {
    const { one, url } = await opened()
    let begun = () => {}
    const isReading = new Promise<void>((resolve) => (begun = resolve))
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    host.state.beforeAnswer = async (path) => {
      if (!path.endsWith('graphql')) return
      begun()
      await held
    }
    const early = member.get(`${url}/conversation`)
    await isReading
    host.state.beforeAnswer = null
    Object.assign(one, { body: 'Edited', updated: new Date().toISOString() })
    await sync(setup)
    release()
    await early
    assert.equal((await member.get(`${url}/conversation`)).body.description, 'Edited')
  })

  test('changes and checks are never an old copy', async () => {
    const { one, url } = await opened()
    one.sha = newSha()
    assert.equal((await member.get(`${url}/files?last=1`)).body.headSha, one.sha)
    await sync(setup)
    await member.get(`${url}/checks`)
    pagesForTests.age(2 * MINUTE)
    one.checks = [{ name: 'test', state: 'failure' }]
    assert.equal((await member.get(`${url}/checks?last=1`)).body.state, 'failing')
  })

  test('when it cannot be read again, that is said, and the copy is not passed off as new', async () => {
    const { url } = await opened()
    host.state.outage = 503
    assert.notEqual((await member.get(`${url}/conversation?last=1`)).body.asOf, null)
    await settle()
    const failed = await member.get(`${url}/conversation`)
    assert.deepEqual([failed.status, failed.body.error.code], [502, 'provider_failed'])
    host.state.outage = null
    assert.equal((await member.get(`${url}/conversation`)).body.asOf, null)
  })

  test('nothing of it is in the database', async () => {
    await opened()
    const { rows: tables } = await pool.query("select table_name from information_schema.tables where table_schema = 'public'")
    for (const { table_name: name } of tables) {
      const { rows } = await pool.query(`select count(*)::int as found from "${name}" as t where t::text like $1`, [`%${SECRET_WORDS}%`])
      assert.equal(rows[0].found, 0, name)
    }
  })
})

describe('who may see a copy', () => {
  test('nobody outside the workspace, nor someone removed from it', async () => {
    const { url } = await opened()
    const outsider = (await signUpOwner('Outsider')).client
    const leaver = await addMember(setup, 'Leaver')
    assert.equal((await leaver.client.get(`${url}/conversation?last=1`)).status, 200)
    assert.equal((await owner.delete(`/members/${leaver.id}`)).status, 204)
    for (const client of [outsider, leaver.client]) {
      for (const part of ['conversation', 'files']) {
        const { status, body } = await client.get(`${url}/${part}?last=1`)
        assert.ok([401, 404].includes(status), `${part}: ${status}`)
        assert.ok(!JSON.stringify(body).includes(SECRET_WORDS))
      }
    }
  })

  test('two workspaces that show the same repository do not share copies', async () => {
    const { one } = await opened()
    const other = await signUpOwner('Other owner', 'Other')
    const token = host.createToken(reader, [])
    const connectionId = (await other.client.post('/connections', { integrationId: setup.integrationId, owner: 'workspace', token })).body.id
    const theirs: Setup = { ...setup, owner: other.client, ownerId: other.session.user.id, connectionId, repositoryId: '' }
    await showRepository(theirs)
    await sync(theirs)
    const { id } = await pullRow(theirs, 1)
    one.body = 'Edited'
    const { asOf, description } = (await other.client.get(`/pull-requests/${id}/conversation?last=1`)).body
    assert.deepEqual([asOf, description], [null, 'Edited'])
  })

  test('not once the host refuses: then nothing read from that repository is shown again', async () => {
    const { url } = await opened()
    host.state.repos[0].readers = []
    try {
      // Sprout cannot know yet. Asking for the present state is what tells it.
      await member.get(`${url}/files?last=1`)
      await settle()
      for (const part of ['conversation', 'files']) {
        const { status, body } = await member.get(`${url}/${part}?last=1`)
        assert.equal(status, 404, part)
        assert.ok(!JSON.stringify(body).includes(SECRET_WORDS))
      }
    } finally {
      host.state.repos[0].readers = ['ada', 'ben', 'cat', 'reader']
    }
  })

  for (const [what, change, undo] of [
    ['the connection stopped working', () => db.update(connections).set({ status: 'failing' }).where(eq(connections.id, setup.connectionId)), () => db.update(connections).set({ status: 'active' }).where(eq(connections.id, setup.connectionId))],
    ['the repository could not be read in the background', () => db.update(repositories).set({ error: 'No' }).where(eq(repositories.id, setup.repositoryId)), () => db.update(repositories).set({ error: null }).where(eq(repositories.id, setup.repositoryId))],
  ] as const) {
    test(`not before asking the host when ${what}`, async () => {
      for (const minutes of [5, 0]) {
        const { one, url } = await opened()
        // Not even one from a moment ago.
        pagesForTests.age((minutes - 5) * MINUTE)
        one.body = 'Edited'
        await change()
        try {
          const { asOf, description } = (await member.get(`${url}/conversation?last=1`)).body
          assert.deepEqual([asOf, description], [null, 'Edited'], `${minutes} minutes old`)
        } finally {
          await undo()
        }
      }
    })
  }

  /** The host was last heard from longer ago than an old copy may rely on. */
  async function quietSince(minutes: number) {
    const shown = await opened()
    await db.update(repositories).set({ syncedAt: new Date(Date.now() - minutes * MINUTE) }).where(eq(repositories.id, setup.repositoryId))
    return shown
  }

  test('without word from the host for a few minutes, it is asked whether the copy may be shown', async () => {
    const { one, url } = await quietSince(4)
    one.body = 'Edited'
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    // Everything but the quick question takes long.
    host.state.beforeAnswer = (path) => (path.endsWith('graphql') ? held : Promise.resolve())
    const { asOf, description } = (await member.get(`${url}/conversation?last=1`)).body
    assert.notEqual(asOf, null)
    assert.equal(description, SECRET_WORDS)
    release()
    assert.equal((await member.get(`${url}/conversation`)).body.description, 'Edited')
  })

  test('access withdrawn at the host since then: the copy is not shown even once', async () => {
    const { url } = await quietSince(4)
    host.state.repos[0].readers = []
    try {
      const { status, body } = await member.get(`${url}/conversation?last=1`)
      assert.equal(status, 404)
      assert.ok(!JSON.stringify(body).includes(SECRET_WORDS))
      assert.equal(pagesForTests.count(), 0)
    } finally {
      host.state.repos[0].readers = ['ada', 'ben', 'cat', 'reader']
    }
  })

  test('nor when the host cannot be asked', async () => {
    const { url } = await quietSince(4)
    host.state.outage = 503
    const { status, body } = await member.get(`${url}/conversation?last=1`)
    assert.deepEqual([status, body.error.code], [502, 'provider_failed'])
    host.state.outage = null
    await db.update(connections).set({ status: 'active' }).where(eq(connections.id, setup.connectionId))
  })

  test('a refusal in the background takes the copies with it', async () => {
    await opened()
    assert.ok(pagesForTests.count() > 0)
    host.state.repos[0].readers = []
    try {
      await sync(setup)
      assert.equal(pagesForTests.count(), 0)
    } finally {
      host.state.repos[0].readers = ['ada', 'ben', 'cat', 'reader']
      await sync(setup)
    }
  })

  test('not after the integration is turned off, even within the minute', async () => {
    const { url } = await opened()
    assert.equal((await member.get(`${url}/conversation`)).status, 200)
    assert.equal((await admin.patch(`/admin/integrations/${setup.integrationId}`, { enabled: false })).status, 200)
    try {
      for (const query of ['', '?last=1']) {
        const { status, body } = await member.get(`${url}/conversation${query}`)
        assert.deepEqual([status, body.error.code], [502, 'refused'])
      }
    } finally {
      await admin.patch(`/admin/integrations/${setup.integrationId}`, { enabled: true })
      await db.update(connections).set({ status: 'active' }).where(eq(connections.id, setup.connectionId))
    }
    // Turning it on again does not bring the copy back.
    assert.equal((await member.get(`${url}/conversation?last=1`)).body.asOf, null)
  })

  test('not after the token or the integration it was read with was replaced', async () => {
    const { one, url } = await opened()
    one.body = 'Edited'
    const replaced = await owner.patch(`/connections/${setup.connectionId}`, { token: host.createToken(reader, []) })
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body))
    assert.equal((await member.get(`${url}/conversation?last=1`)).body.description, 'Edited')

    pagesForTests.age(5 * MINUTE)
    one.body = 'Edited again'
    await db.update(integrations).set({ config: { clientId: 'another' } }).where(eq(integrations.id, setup.integrationId))
    assert.equal((await member.get(`${url}/conversation?last=1`)).body.description, 'Edited again')
    await db.update(integrations).set({ config: {} }).where(eq(integrations.id, setup.integrationId))
  })

  test('not after the repository is hidden or the connection removed', async () => {
    const mine = await setUp('github', admin)
    try {
      const hidden = await opened(mine, mine.owner)
      await mine.owner.request('PUT', `/connections/${mine.connectionId}/repositories`, { repositoryIds: [] })
      assert.equal((await mine.owner.get(`${hidden.url}/conversation?last=1`)).status, 404)
      await showRepository(mine)
      const cut = await opened(mine, mine.owner)
      assert.equal((await mine.owner.delete(`/connections/${mine.connectionId}`)).status, 200)
      assert.equal((await mine.owner.get(`${cut.url}/conversation?last=1`)).status, 404)
    } finally {
      await mine.host.stop()
    }
  })
})

test('merging and reviewing ask the host, whatever copy was shown', async () => {
  const connectionId = await connectAccount(setup, member, ada)
  const { one, url } = await opened()
  const shown = (await member.get(`${url}/files`)).body
  assert.notEqual((await member.get(`${url}/conversation?last=1`)).body.asOf, null)
  await settle()
  one.sha = newSha()
  const line = { path: 'src/greet.ts', side: 'new', line: 2, body: 'Here' }
  for (const action of [
    { kind: 'merge', method: 'merge' },
    { kind: 'review', verdict: 'approve', body: '', comments: [] },
    { kind: 'review', verdict: 'comment', body: '', comments: [line] },
  ]) {
    const { status, body } = await member.post(`${url}/actions`, { requestId: randomUUID(), connectionId, headSha: shown.headSha, action })
    assert.deepEqual([status, body.error.code], [409, 'head_moved'])
  }
  assert.deepEqual(host.state.writes, [])
})

describe('reading many files', () => {
  const files = (count: number) => Array.from({ length: count }, (_, n) => ({ path: `src/${n}.ts`, status: 'modified' as const, patch: `@@ -1 +1 @@\n-${n}\n+${n + 1}` }))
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

describe('how much is kept', () => {
  const place = (n: number, scope = 'a') => ({ pullRequestId: `pull-${n}`, repositoryId: 'repo', part: 'conversation', scope })
  const last = true
  beforeEach(() => pagesForTests.clear())

  test('only so many, and the ones used longest ago go first', async () => {
    for (let n = 0; n < pagesForTests.MAX_ENTRIES; n++) await keptPage(place(n), async () => n)
    await keptPage(place(0), async () => 'read again')
    await keptPage(place(1000), async () => 1000)
    assert.equal(pagesForTests.count(), pagesForTests.MAX_ENTRIES)
    assert.equal((await keptPage(place(0), async () => 'read again')).value, 0)
    assert.equal((await keptPage(place(1), async () => 'read again')).value, 'read again')
  })

  test('those still being read count too, and only so many are read at once', async () => {
    const { MAX_ENTRIES, MAX_READING, MAX_READING_EACH } = pagesForTests
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const begin = (n: number, repositoryId: string) => keptPage({ ...place(n), repositoryId }, () => held).then(() => 'read', () => 'refused')
    // One slow repository leaves room for the others.
    const all = Array.from({ length: 50 }, (_, n) => begin(n, 'slow'))
    assert.equal(pagesForTests.reading(), MAX_READING_EACH)
    for (let n = 50; n < 300; n++) all.push(begin(n, `repo-${n}`))
    assert.equal(pagesForTests.reading(), MAX_READING)
    assert.equal(pagesForTests.count(), MAX_READING)
    // Throwing the entries away does not make room, because the reading goes on.
    pagesForTests.clear()
    await assert.rejects(keptPage(place(999), async () => 'one more'), /Too much/)
    release()
    const ended = await Promise.all(all)
    assert.equal(ended.filter((how) => how === 'read').length, MAX_READING)
    assert.equal(pagesForTests.reading(), 0)
    // Full of copies, a new reading takes the place of the oldest from the start.
    for (let n = 0; n < MAX_ENTRIES; n++) await keptPage(place(n), async () => n)
    const late = keptPage(place(1000), () => new Promise((resolve) => setTimeout(resolve, 20, 'late')))
    assert.equal(pagesForTests.count(), MAX_ENTRIES)
    await late
    assert.equal(pagesForTests.count(), MAX_ENTRIES)
  })

  test('only so large, together', async () => {
    const large = 'x'.repeat(pagesForTests.MAX_SIZE * 0.4)
    for (let n = 0; n < 3; n++) await keptPage(place(n), async () => large)
    assert.equal(pagesForTests.count(), 2)
    await keptPage(place(9), async () => 'x'.repeat(pagesForTests.MAX_SIZE + 1))
    assert.equal(pagesForTests.count(), 0)
  })

  test('not for longer than a day, and not when read in another way', async () => {
    await keptPage(place(1), async () => 'old')
    pagesForTests.age(5 * MINUTE)
    assert.equal((await keptPage(place(1, 'b'), async () => 'new', { last })).value, 'new')
    assert.equal((await keptPage(place(1, 'a'), async () => 'newer', { last })).value, 'newer')
    pagesForTests.age(25 * 60 * MINUTE)
    assert.deepEqual(await keptPage(place(1), async () => 'newest', { last }), { value: 'newest', asOf: null })
  })

  test('a refusal takes everything of that repository with it, being out of reach does not', async () => {
    const fail = (status: number) => async () => Promise.reject(new ProviderError('unavailable', 'No', status))
    for (const n of [1, 2]) await keptPage(place(n), async () => n)
    pagesForTests.age(5 * MINUTE)
    await assert.rejects(keptPage(place(1), fail(503)))
    assert.equal(pagesForTests.count(), 2)
    await assert.rejects(keptPage(place(1), fail(403)))
    assert.equal(pagesForTests.count(), 0)
  })
})
