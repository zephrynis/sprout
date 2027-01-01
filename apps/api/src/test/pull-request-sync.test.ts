/** Choosing repositories, and keeping their pull requests up to date. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import type { CodeHostStandIn } from './code-host.ts'
import { type Client, closeDatabase, createClient, signUpOwner } from './helpers.ts'
import { newPullState, newSha, pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, connectAccount, pullRow, setUp, showRepository, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { connections, integrations, pullRequests, repositories, syncJobs } = await import('../db/schema.ts')
const { categoryOf } = await import('../pulls/categories.ts')
const { enqueue } = await import('../pulls/queue.ts')
const { enqueueDue, forgetPauses, runJobs } = await import('../pulls/worker.ts')

let admin: Client
const setups: Setup[] = []
const hosts = {} as Record<'github' | 'gitlab' | 'forgejo', Setup>

before(async () => {
  admin = (await signUpOwner('Admin')).client
  for (const kind of ['github', 'gitlab', 'forgejo'] as const) setups.push((hosts[kind] = await setUp(kind, admin, { show: false })))
})
after(async () => {
  await Promise.all(setups.map(({ host }) => host.stop()))
  await closeDatabase()
})

const repository = async (setup: Setup) => (await db.select().from(repositories).where(eq(repositories.id, setup.repositoryId)))[0]
const jobs = (setup: Setup) => db.select().from(syncJobs).where(eq(syncJobs.repositoryId, setup.repositoryId))
const requests = (host: CodeHostStandIn, part: string) => host.state.requests.filter(({ path }) => path.includes(part)).length

describe('choosing repositories', () => {
  test('nothing is shown or read until an owner chooses', async () => {
    const { owner, host, connectionId } = hosts.github
    host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada }))
    host.state.requests = []
    await enqueueDue()
    await runJobs()
    assert.deepEqual(host.state.requests, [])
    assert.deepEqual((await owner.get('/repositories')).body, [])
    const listed = (await owner.get(`/connections/${connectionId}/repositories`)).body
    assert.deepEqual(listed.shown, [])
    assert.equal(listed.repositories.length, 2)
  })

  test('only owners choose, only from what the connection reaches, and never through a personal one', async () => {
    const { owner, connectionId } = hosts.github
    const { client: member } = await addMember(hosts.github, 'Mem')
    const choose = (client: Client, repositoryIds: string[], id = connectionId) => client.request('PUT', `/connections/${id}/repositories`, { repositoryIds })
    assert.equal((await choose(member, ['1'])).status, 403)
    const { client: stranger } = await signUpOwner('Stranger')
    assert.equal((await choose(stranger, ['1'])).status, 404)
    assert.equal((await choose(owner, ['1', '77'])).status, 404)
    assert.deepEqual((await owner.get('/repositories')).body, [])
    const personal = await connectAccount(hosts.github, owner, ada)
    assert.equal((await choose(owner, ['1'], personal)).status, 400)
    const { token } = (await owner.post('/tokens', { name: 'Script' })).body
    const asScript = await createClient().request('PUT', `/connections/${connectionId}/repositories`, { repositoryIds: ['1'] }, { Authorization: `Bearer ${token}` })
    assert.equal(asScript.status, 403)

    for (const setup of setups) await showRepository(setup)
    const [seen] = (await member.get('/repositories')).body
    assert.equal(seen.name, 'acme/website')
    assert.deepEqual((await stranger.get('/repositories')).body, [])
    assert.deepEqual((await owner.get(`/connections/${connectionId}/repositories`)).body.shown, ['1'])
  })

  test('hiding a repository forgets its pull requests; so does disconnecting', async () => {
    const setup = await setUp('forgejo', admin)
    setups.push(setup)
    setup.host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada }))
    await sync(setup)
    assert.ok(await pullRow(setup, 1))
    // Hiding works even while the host is down.
    setup.host.state.outage = 500
    await setup.owner.request('PUT', `/connections/${setup.connectionId}/repositories`, { repositoryIds: [] })
    assert.equal(await db.$count(pullRequests, eq(pullRequests.repositoryId, setup.repositoryId)), 0)
    setup.host.state.outage = null
    await showRepository(setup)
    await setup.owner.delete(`/connections/${setup.connectionId}`)
    assert.deepEqual((await setup.owner.get('/repositories')).body, [])
  })

  test('a repository can only be shown once', async () => {
    const { owner, host, integrationId } = hosts.github
    const second = await owner.post('/connections', { integrationId, owner: 'workspace', token: host.createToken(ada, []), name: 'Second' })
    const refused = await owner.request('PUT', `/connections/${second.body.id}/repositories`, { repositoryIds: ['1', '2'] })
    assert.equal(refused.body.error.code, 'already_shown')
    assert.equal((await owner.get('/repositories')).body.length, 1)
  })
})

for (const kind of ['github', 'gitlab', 'forgejo'] as const) {
  describe(`keeping up with ${kind}`, () => {
    let setup: Setup
    let host: CodeHostStandIn
    before(() => {
      setup = hosts[kind]
      host = setup.host
    })
    beforeEach(async () => {
      Object.assign(host.state, newPullState(), { outage: null, requests: [] })
      await db.delete(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
      await db.update(repositories).set({ syncedAt: null, etag: null, error: null }).where(eq(repositories.id, setup.repositoryId))
      forgetPauses()
    })

    test('the first reading takes open ones of any age and recent finished ones', async () => {
      const old = new Date(Date.now() - 200 * 24 * 60 * 60_000).toISOString()
      host.state.pulls.push(
        pull({ repoId: 1, number: 1, author: ada, updated: old, created: old }),
        pull({ repoId: 1, number: 2, author: ada, updated: old, created: old, state: 'closed' }),
        pull({ repoId: 1, number: 3, author: ben, state: 'closed', merged: true, endedBy: ben }),
        pull({ repoId: 1, number: 4, author: ben, title: 'Newest' }),
      )
      await sync(setup)
      const rows = await db.select().from(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
      assert.deepEqual(rows.map(({ number }) => number).sort(), [1, 3, 4])
      const newest = await pullRow(setup, 4)
      assert.deepEqual([newest.title, newest.state, newest.authorName], ['Newest', 'open', 'ben'])
      // Four lines added, but only two of them outside tests.
      assert.deepEqual([newest.additions, newest.deletions, newest.coreAdditions, newest.coreDeletions], [4, 1, 2, 1])
      assert.ok((await repository(setup)).syncedAt)
      assert.deepEqual(await jobs(setup), [])
    })

    test('later readings pick up new ones, changes and merges', async () => {
      host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada }), pull({ repoId: 1, number: 2, author: ada }))
      await sync(setup)
      const [first] = host.state.pulls
      const now = () => new Date().toISOString()
      Object.assign(first, { title: 'Renamed', sha: newSha(), checks: [{ name: 'test', state: 'failure' }], updated: now() })
      Object.assign(host.state.pulls[1], { state: 'closed', merged: true, endedBy: ben, updated: now() })
      host.state.pulls.push(pull({ repoId: 1, number: 3, author: ben, created: now(), updated: now() }))
      await sync(setup)
      const one = await pullRow(setup, 1)
      assert.deepEqual([one.title, one.headSha, one.checksState], ['Renamed', first.sha, 'failing'])
      assert.equal((await pullRow(setup, 2)).state, 'merged')
      assert.equal((await pullRow(setup, 3)).state, 'open')
    })

    test('checks that finish are noticed although the pull request has not changed', async () => {
      const one = pull({ repoId: 1, number: 1, author: ada, checks: [{ name: 'test', state: 'pending' }] })
      host.state.pulls.push(one)
      await sync(setup)
      assert.equal((await pullRow(setup, 1)).checksState, 'pending')
      one.checks[0].state = 'success'
      await sync(setup)
      assert.equal((await pullRow(setup, 1)).checksState, 'passing')
    })

    test('a problem with the repository is shown on it, and not on the connection', async () => {
      await sync(setup)
      const repo = host.state.repos[0]
      host.state.repos.shift()
      await sync(setup)
      assert.match((await repository(setup)).error!, /404/)
      const [connection] = await db.select().from(connections).where(eq(connections.id, setup.connectionId))
      assert.equal(connection.status, 'active')
      host.state.repos.unshift(repo)
      await sync(setup)
      assert.equal((await repository(setup)).error, null)
    })
  })
}

describe('the list of what to read', () => {
  let setup: Setup
  let host: CodeHostStandIn
  const one = pull({ repoId: 1, number: 1, author: ada })
  before(() => {
    setup = hosts.github
    host = setup.host
  })
  beforeEach(async () => {
    Object.assign(host.state, newPullState(), { outage: null, requests: [], beforeAnswer: null })
    host.state.pulls.push(one)
    await sync(setup)
    host.state.requests = []
  })
  const soon = { due: () => new Date(Date.now() + 60_000) }

  test('many events about one pull request are one reading', async () => {
    for (let n = 0; n < 30; n++) await enqueue(db, setup.repositoryId, [1], 5000)
    assert.equal((await jobs(setup)).length, 1)
    await runJobs()
    assert.equal(requests(host, '/pulls/1'), 0, 'not before its time')
    await runJobs(soon)
    assert.equal(requests(host, '/pulls/1/reviews'), 1)
    assert.deepEqual(await jobs(setup), [])
  })

  test('an event that arrives during a reading causes another', async () => {
    let interrupted = false
    host.state.beforeAnswer = async (path) => {
      if (interrupted || !path.endsWith('/pulls/1')) return
      interrupted = true
      await enqueue(db, setup.repositoryId, [1])
    }
    await enqueue(db, setup.repositoryId, [1])
    await runJobs(soon)
    assert.equal(requests(host, '/pulls/1/reviews'), 2)
    assert.deepEqual(await jobs(setup), [])
  })

  test('two workers never do the same job', async () => {
    await enqueue(db, setup.repositoryId, [1])
    await Promise.all([runJobs(), runJobs(), runJobs()])
    assert.equal(requests(host, '/pulls/1/reviews'), 1)
  })

  test('a host that asks for a pause gets one, and the connection stays healthy', async () => {
    host.state.outage = 429
    await enqueue(db, setup.repositoryId, [1])
    await runJobs()
    const asked = host.state.requests.length
    host.state.outage = null
    await enqueue(db, setup.repositoryId, [1])
    await runJobs()
    assert.equal(host.state.requests.length, asked, 'nothing more was sent')
    const [connection] = await db.select().from(connections).where(eq(connections.id, setup.connectionId))
    assert.equal(connection.status, 'active')
    forgetPauses()
    await runJobs({ due: () => new Date(Date.now() + 2 * 60 * 60_000) })
    assert.deepEqual(await jobs(setup), [])
  })

  test('an outage is tried again later; a clear no is not', async () => {
    host.state.outage = 503
    await enqueue(db, setup.repositoryId, [1])
    await runJobs()
    const [waiting] = await jobs(setup)
    assert.equal(waiting.attempts, 1)
    assert.ok(waiting.runAt > new Date())
    host.state.outage = null
    await enqueue(db, setup.repositoryId, [1, 999])
    await runJobs(soon)
    assert.deepEqual(await jobs(setup), [])
    assert.equal(await pullRow(setup, 999), undefined)
  })

  test('nothing is read for a service that is turned off, or a connection that has ended', async () => {
    await db.update(integrations).set({ enabled: false }).where(eq(integrations.id, setup.integrationId))
    await enqueue(db, setup.repositoryId, [1])
    await runJobs()
    await db.update(integrations).set({ enabled: true }).where(eq(integrations.id, setup.integrationId))
    await db.update(connections).set({ status: 'expired' }).where(eq(connections.id, setup.connectionId))
    await runJobs()
    assert.deepEqual(host.state.requests, [])
    await db.update(connections).set({ status: 'active' }).where(eq(connections.id, setup.connectionId))
    await runJobs()
    assert.ok(host.state.requests.length > 0)
  })

  test('repositories are polled often, less often when there are many, and rarely with events', async () => {
    const wait = async () => {
      const now = new Date()
      await db.update(repositories).set({ nextSyncAt: new Date(0) }).where(eq(repositories.id, setup.repositoryId))
      await enqueueDue(now)
      return Math.round(((await repository(setup)).nextSyncAt.getTime() - now.getTime()) / 60_000)
    }
    assert.equal(await wait(), 2)
    const { workspaceId, integrationId, connectionId } = await repository(setup)
    await db.insert(repositories).values(Array.from({ length: 21 }, (_, n) => ({ workspaceId, integrationId, connectionId, hostId: `many-${n}`, name: `acme/${n}`, private: true, nextSyncAt: new Date(Date.now() + 1e9) })))
    assert.equal(await wait(), 10)
    await db.update(repositories).set({ lastEventAt: new Date() }).where(eq(repositories.id, setup.repositoryId))
    assert.equal(await wait(), 30)
    await runJobs()
  })

  test('only owners ask for a reading by hand', async () => {
    const { client: member } = await addMember(setup, 'Eager')
    assert.equal((await member.post(`/repositories/${setup.repositoryId}/sync`)).status, 403)
    assert.equal((await hosts.gitlab.owner.post(`/repositories/${setup.repositoryId}/sync`)).status, 404)
    assert.equal((await setup.owner.post(`/repositories/${setup.repositoryId}/sync`)).status, 202)
    assert.equal((await jobs(setup)).length, 1)
  })
})

test('files are sorted by what they are for', () => {
  const expected = {
    'src/app.ts': 'implementation', 'src/app.test.ts': 'tests', 'tests/README.md': 'tests', 'README.md': 'documentation', 'docs/api.html': 'documentation',
    'pnpm-lock.yaml': 'generated', 'apps/web/src/routeTree.gen.ts': 'generated', 'drizzle/meta/_journal.json': 'generated', 'drizzle/0001_x.sql': 'implementation',
    'drizzle/20261229225636_x/snapshot.json': 'generated', 'drizzle/20261229225636_x/migration.sql': 'implementation',
    '.github/workflows/ci.yaml': 'configuration', 'package.json': 'configuration', 'data/countries.json': 'implementation', Dockerfile: 'configuration', 'src/contest.ts': 'implementation',
  }
  for (const [path, category] of Object.entries(expected)) assert.equal(categoryOf(path), category, path)
})
