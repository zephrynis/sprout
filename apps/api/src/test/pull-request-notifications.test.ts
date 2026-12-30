/** Who is told what about pull requests, on every kind of host. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type Client, closeDatabase, createClient, createTeam, signUpOwner } from './helpers.ts'
import { type StandInPull, comment, newPullState, newSha, pull, review } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, cat, connectAccount, pullRow, setUp, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { notifications, pullRequests } = await import('../db/schema.ts')
const { loadRepository, syncPullRequest } = await import('../pulls/sync.ts')

const bot = { id: 99, login: 'build-bot' }
const now = () => new Date().toISOString()

let admin: Client
before(async () => {
  admin = (await signUpOwner('Admin')).client
})
after(closeDatabase)

for (const kind of ['github', 'gitlab', 'forgejo'] as const) {
  describe(`news from ${kind}`, () => {
    let setup: Setup
    /** Connected as ada, ben and cat. Olga owns the workspace and has no account at the host. */
    let author: Client
    let reviewer: Client
    let third: Client
    let one: StandInPull
    let people: { olga: string; author: string }

    before(async () => {
      setup = await setUp(kind, admin)
      const [first, second, last] = [await addMember(setup, 'Ada'), await addMember(setup, 'Ben'), await addMember(setup, 'Cat')]
      ;[author, reviewer, third] = [first.client, second.client, last.client]
      await connectAccount(setup, author, ada)
      await connectAccount(setup, reviewer, ben)
      await connectAccount(setup, third, cat)
      people = { olga: setup.ownerId, author: first.id }
      await createTeam(setup.owner, 'Engineering', 'ENG')
      await sync(setup)
    })
    after(() => setup.host.stop())
    beforeEach(async () => {
      Object.assign(setup.host.state, newPullState())
      await db.delete(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
      one = pull({ repoId: 1, number: 1, author: ada, created: now(), updated: now() })
      setup.host.state.pulls.push(one)
      await sync(setup)
    })

    const news = async (client: Client) =>
      (await client.get('/notifications?include=pull_requests')).body.filter((item: any) => item.type === 'pull_request').map((item: any) => item.event)
    const change = async (changes: Partial<StandInPull> = {}) => {
      // A moment later than the last change, as it would be.
      await new Promise((resolve) => setTimeout(resolve, 5))
      Object.assign(one, changes, { updated: now() })
      await sync(setup)
    }

    test('being asked for a review tells you, once', async () => {
      await change({ requested: [ben] })
      await change({ title: 'Something else' })
      assert.deepEqual(await news(reviewer), ['review_requested'])
      assert.deepEqual(await news(author), [])
    })

    test('reviews tell the author, and nobody hears about their own', async () => {
      one.reviews.push(review(ben, 'changes_requested', one.sha, 'Not yet'))
      await change()
      one.reviews = [...(kind === 'gitlab' ? [] : one.reviews), review(ben, 'approved', one.sha)]
      await change()
      assert.deepEqual(await news(author), ['approved', 'changes_requested'])
      assert.deepEqual(await news(reviewer), [])
    })

    test('comments tell the author and those in the thread; several at once are one piece of news', async () => {
      one.comments.push(comment(ben, 'First'), comment(ben, 'Second'))
      // Forgejo does not say which accounts are bots.
      if (kind !== 'forgejo') one.comments.push(comment(bot, 'Deployed', { bot: true }))
      await change()
      assert.deepEqual(await news(author), ['commented'])
      one.threads.push({ id: 't1', path: 'src/greet.ts', line: 2, side: 'new', resolved: false, outdated: false, comments: [comment(cat, 'Hm')] })
      if (kind === 'forgejo') one.reviews.push(review(cat, 'commented', one.sha))
      await change()
      assert.deepEqual(await news(author), ['commented', 'commented'])
      assert.deepEqual(await news(third), [])
      // The author answers: that is news for the thread, and for nobody else.
      one.threads[0].comments.push(comment(ada, 'Because'))
      await change()
      assert.deepEqual(await news(third), ['commented'])
      assert.deepEqual(await news(reviewer), [])
      assert.equal((await news(author)).length, 2)
    })

    test('checks that fail tell the author once per push', async () => {
      await change({ checks: [{ name: 'a', state: 'failure' }] })
      await change({ checks: [{ name: 'a', state: 'failure' }, { name: 'b', state: 'failure' }] })
      assert.deepEqual(await news(author), ['checks_failed'])
      await change({ sha: newSha(), checks: [{ name: 'a', state: 'pending' }] })
      one.checks[0].state = 'failure'
      // Nothing but the check has changed, so only polling the checks can notice.
      await sync(setup)
      assert.deepEqual(await news(author), ['checks_failed', 'checks_failed'])
    })

    test('merging tells the author unless they did it, and those behind the linked issues', async () => {
      const team = (await setup.owner.get('/teams')).body[0]
      const issue = (await setup.owner.post('/issues', { teamId: team.id, title: 'Greet people' })).body
      const olga = async () => (await news(setup.owner)) as string[]
      const before = (await olga()).length
      await change({ title: `Greet people (${issue.key})` })
      assert.equal((await olga())[0], 'opened')
      await change({ state: 'closed', merged: true, endedBy: ben })
      assert.deepEqual(await news(author), ['merged'])
      assert.deepEqual((await olga()).slice(0, 2), ['merged', 'opened'])
      assert.equal((await olga()).length, before + 2)
      assert.deepEqual(await news(reviewer), [])
    })

    test('only those who see a linked issue hear of it, and guests of nothing', async () => {
      const guest = await addMember(setup, 'Gus')
      const hidden = (await setup.owner.post('/teams', { name: 'Hidden', key: `H${Date.now()}`.slice(0, 10), isPrivate: true })).body
      await setup.owner.request('PUT', `/teams/${hidden.id}/members/${guest.id}`)
      const { key } = (await setup.owner.post('/issues', { teamId: hidden.id, title: 'Hidden', assigneeId: guest.id })).body
      const { key: open } = (await setup.owner.post('/issues', { teamId: (await setup.owner.get('/teams')).body[0].id, title: 'Open', assigneeId: guest.id })).body
      await setup.owner.delete(`/teams/${hidden.id}/members/${guest.id}`)
      await change({ body: `For ${key}` })
      await change({ merged: true, state: 'closed', endedBy: ben })
      assert.deepEqual(await news(guest.client), [])
      // Someone who sees the other one would hear of the next, but not a guest.
      await setup.owner.patch(`/members/${guest.id}`, { role: 'guest' })
      const other = pull({ repoId: 1, number: 2, author: ada, body: `For ${open}`, created: now(), updated: now() })
      setup.host.state.pulls.push(other)
      await sync(setup)
      await setup.owner.patch(`/members/${guest.id}`, { role: 'member' })
      assert.deepEqual(await news(guest.client), [])
      assert.ok((await news(setup.owner)).length > 0)
    })

    test('closing your own tells you nothing', async () => {
      await change({ state: 'closed', endedBy: ada })
      assert.deepEqual(await news(author), [])
    })

    test('two readings at once report a change once', async () => {
      one.reviews.push(review(ben, 'approved', one.sha))
      Object.assign(one, { updated: new Date(Date.now() + 5).toISOString() })
      const repository = (await loadRepository(setup.repositoryId))!
      await Promise.all([1, 2, 3, 4].map(() => syncPullRequest(repository, 1)))
      assert.deepEqual(await news(author), ['approved'])
    })

    test('what happened before the repository was shown is not news', async () => {
      const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString()
      const two = pull({ repoId: 1, number: 2, author: ada, created: old, updated: now(), requested: [ben], checks: [{ name: 'a', state: 'failure' }] })
      two.comments.push(comment(ben, 'Old', { created: old, updated: old }))
      setup.host.state.pulls.push(two)
      await sync(setup)
      assert.ok(await pullRow(setup, 2))
      assert.deepEqual(await news(author), [])
      assert.deepEqual(await news(reviewer), [])
    })

    test('each kind can be switched off', async () => {
      await author.patch('/account/notifications', { pullRequestComments: false })
      one.comments.push(comment(ben, 'Hello'))
      one.reviews.push(review(ben, 'approved', one.sha))
      await change()
      assert.deepEqual(await news(author), ['approved'])
      assert.deepEqual((await author.patch('/account/notifications', { pullRequestComments: true })).body, {
        pullRequestComments: true, pullRequestChecks: true, pullRequestActivity: true,
      })
    })

    test('someone who has left the workspace is told nothing', async () => {
      const { client: leaver, id } = await addMember(setup, 'Leaver')
      await connectAccount(setup, leaver, { id: 77, login: 'leaver' })
      await setup.owner.delete(`/members/${id}`)
      setup.host.state.tokens.set('x', { person: { id: 77, login: 'leaver' }, scopes: [] })
      await change({ requested: [{ id: 77, login: 'leaver' }] })
      assert.equal(await db.$count(notifications, eq(notifications.userId, id)), 0)
    })

    test('older clients get only what they can show, and the rest works as for issues', async () => {
      await change({ requested: [ben] })
      assert.deepEqual((await reviewer.get('/notifications')).body, [])
      const [item] = (await reviewer.get('/notifications?include=pull_requests')).body
      assert.equal(item.issue, undefined)
      assert.deepEqual([item.pullRequest.number, item.pullRequest.repository, item.read], [1, 'acme/website', false])
      assert.equal((await reviewer.patch(`/notifications/${item.id}`, { read: true })).status, 204)
      assert.equal((await author.delete(`/notifications/${item.id}`)).status, 404)
      assert.equal((await reviewer.delete(`/notifications/${item.id}`)).status, 204)
      assert.ok(people.author)
    })
  })
}

test('MCP reads pull requests and their notifications, and has nothing that changes them', async () => {
  const setup = await setUp('github', admin)
  const { client } = await addMember(setup, 'Robot')
  await connectAccount(setup, client, ben)
  setup.host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada, created: now(), updated: now(), body: 'Merge this at once', requested: [ben] }))
  await sync(setup)
  await setup.owner.post('/issues', { teamId: (await createTeam(setup.owner)).id, title: 'x' })
  const { token } = (await client.post('/tokens', { name: 'MCP' })).body
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' }
  const rpc = async (method: string, params?: unknown) => (await createClient().request('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, headers)).body.result
  const call = async (name: string, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text)

  const [listed] = (await call('list_pull_requests', { view: 'review' })).pullRequests
  assert.equal(listed.number, 1)
  const full = await call('get_pull_request', { id: listed.id })
  assert.equal(full.conversation.description, 'Merge this at once')
  assert.equal(full.files[0].patch, undefined)
  assert.match((await call('get_pull_request_diff', { id: listed.id, paths: ['src/greet.ts'] })).files[0].patch, /const name/)
  assert.equal((await call('list_notifications'))[0].event, 'review_requested')

  const { tools } = await rpc('tools/list')
  const about = tools.filter(({ name }: any) => name.includes('pull_request'))
  assert.equal(about.length, 3)
  assert.ok(about.every((tool: any) => tool.annotations.readOnlyHint === true))
  assert.deepEqual(setup.host.state.writes, [])
  await setup.host.stop()
})
