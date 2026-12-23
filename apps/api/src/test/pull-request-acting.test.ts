/** Acting on pull requests: as whom, on what, how often, and what is never sent. */
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { and, desc, eq } from 'drizzle-orm'
import type { CodeHostStandIn } from './code-host.ts'
import { type Client, closeDatabase, createClient, signUpOwner } from './helpers.ts'
import { type StandInPull, comment, newPullState, newSha, pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, cat, connectAccount, pullRow, setUp, sync } from './pull-request-setup.ts'

const { forgetAppAnswers } = await import('../connections/app-answers.ts')
const { ActorClient } = await import('../connections/actor.ts')
const { locate } = await import('../connections/code-host.ts')
const { db } = await import('../db/client.ts')
const { connections, integrations, pullRequestActions, pullRequests, repositories } = await import('../db/schema.ts')
const { sealIntegration } = await import('../connections/credentials.ts')
const { limitsForTests } = await import('../rate-limit.ts')

let admin: Client
const setups = {} as Record<'github' | 'gitlab' | 'forgejo', Setup>
/** Everything any test was answered, to be searched for what a host said. */
const transcript: string[] = []

before(async () => {
  admin = (await signUpOwner('Admin')).client
  for (const kind of ['github', 'gitlab', 'forgejo'] as const) setups[kind] = await setUp(kind, admin)
  await admin.patch(`/admin/integrations/${setups.gitlab.integrationId}`, { actionsEnabled: true })
})
after(async () => {
  await Promise.all(Object.values(setups).map(({ host }) => host.stop()))
  await closeDatabase()
})
beforeEach(() => limitsForTests.clear())

/** Starts with one fresh pull request by ben, saved in Sprout. */
async function fresh(setup: Setup, given: Partial<StandInPull> = {}) {
  Object.assign(setup.host.state, newPullState(), { outage: null, requests: [], beforeAnswer: null })
  await db.delete(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
  const now = new Date().toISOString()
  const one = pull({ repoId: 1, number: 1, author: ben, title: 'Greet people', created: now, updated: now, ...given })
  setup.host.state.pulls.push(one)
  await sync(setup)
  setup.host.state.requests = []
  return { one, id: (await pullRow(setup, 1)).id }
}
/** The account someone would be shown if they have one there. Tests about having several name it themselves. */
async function shownAccount(client: Client, integrationId: string | undefined): Promise<string> {
  const { body } = await client.get('/connections?owner=personal')
  const own = Array.isArray(body) ? body.find((one: any) => one.integration.id === integrationId) : undefined
  return own?.id ?? randomUUID()
}
async function send(client: Client, id: string, headSha: string, action: object, requestId: string = randomUUID(), connectionId?: string) {
  // Looked up here, because asking Sprout for the pull request can make it read from the host.
  connectionId ??= await shownAccount(client, (await db.select({ id: repositories.integrationId }).from(pullRequests).innerJoin(repositories, eq(repositories.id, pullRequests.repositoryId)).where(eq(pullRequests.id, id)))[0]?.id)
  const response = await client.post(`/pull-requests/${id}/actions`, { requestId, connectionId, headSha, action })
  transcript.push(JSON.stringify(response.body))
  return response
}
const refusal = (response: { status: number; body: any }) => [response.status, response.body.error?.code]
const statusOf = async (id: string) => (await db.select().from(connections).where(eq(connections.id, id)))[0].status
const lastAction = async () => (await db.select().from(pullRequestActions).orderBy(desc(pullRequestActions.createdAt)).limit(1))[0]

const EVERYTHING: object[] = [
  { kind: 'comment', body: 'x' }, { kind: 'edit_comment', commentId: 'issue:1', body: 'x' }, { kind: 'delete_comment', commentId: 'issue:1' },
  { kind: 'review', verdict: 'approve', body: '', comments: [] }, { kind: 'reply', threadId: 't1', body: 'x' }, { kind: 'resolve', threadId: 't1', resolved: true },
  { kind: 'request_reviewers', add: [{ id: '11', name: 'ada' }], remove: [] }, { kind: 'merge', method: 'merge' }, { kind: 'enable_auto_merge', method: 'merge' },
  { kind: 'disable_auto_merge' }, { kind: 'update_branch' }, { kind: 'draft' }, { kind: 'ready' }, { kind: 'close' }, { kind: 'reopen' },
  { kind: 'edit', title: 'x' }, { kind: 'labels', labels: [] }, { kind: 'rerun_checks' },
]

describe('as whom', () => {
  test('without a personal connection nothing is sent, although the workspace has one', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    for (const action of EVERYTHING) assert.deepEqual(refusal(await send(setup.owner, id, one.sha, action)), [403, 'no_account'], JSON.stringify(action))
    const opened = await setup.owner.post('/pull-requests', { requestId: randomUUID(), connectionId: randomUUID(), repositoryId: setup.repositoryId, title: 'x', source: 'feature', target: 'main' })
    assert.deepEqual(refusal(opened), [403, 'no_account'])
    assert.equal((await setup.owner.get(`/repositories/${setup.repositoryId}/branches`)).status, 403)
    assert.equal((await setup.owner.get(`/pull-requests/${id}/abilities`)).body.problem, 'no_account')
    assert.deepEqual(setup.host.state.requests, [], 'not one request reached the host')
  })

  test('someone else\'s connection, one at another service, and one only for identity are never used', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client: other } = await addMember(setup, 'Has one')
    await connectAccount(setup, other, ada)
    const { client } = await addMember(setup, 'Has none')
    await connectAccount(setups.forgejo, client, ada)
    setup.host.state.requests = []
    assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'x' })), [403, 'no_account'])

    const token = setup.host.createToken(cat, [])
    const made = await client.post('/connections', { integrationId: setup.integrationId, owner: 'personal', token, access: 'identify' })
    assert.equal(made.body.access, 'identify')
    setup.host.state.requests = []
    assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'x' })), [403, 'identity_only'])
    assert.equal((await client.get(`/pull-requests/${id}/abilities`)).body.problem, 'identity_only')
    assert.deepEqual(setup.host.state.requests, [])
    // Replacing the token does not quietly allow more.
    await client.patch(`/connections/${made.body.id}`, { token: setup.host.createToken(cat, []) })
    assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'x' })), [403, 'identity_only'])
    await client.patch(`/connections/${made.body.id}`, { access: 'act' })
    assert.equal((await send(client, id, one.sha, { kind: 'comment', body: 'x' })).status, 200)
    assert.equal(setup.host.state.writes[0].login, 'cat')
    // Naming someone else's connection does not work either.
    const theirs = (await other.get('/connections?owner=personal')).body[0].id
    assert.equal((await client.request('PUT', `/pull-requests/${id}/account`, { connectionId: theirs })).status, 404)
    assert.equal((await client.request('PUT', `/pull-requests/${id}/account`, { connectionId: setup.connectionId })).status, 404)
  })

  test('a Forgejo token that cannot say whose it is can only read', async () => {
    const setup = setups.forgejo
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Unnamed')
    const token = setup.host.createToken(ada, ['write:repository', 'write:issue'])
    assert.equal((await client.post('/connections', { integrationId: setup.integrationId, owner: 'personal', token })).body.accountName, null)
    setup.host.state.requests = []
    assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'x' })), [403, 'no_account'])
    assert.deepEqual(setup.host.state.requests, [])
  })

  test('only a browser session will do: not an API token, and not another site', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Scripted')
    await connectAccount(setup, client, ada)
    const { token } = (await client.post('/tokens', { name: 'Script' })).body
    const headers = { Authorization: `Bearer ${token}` }
    setup.host.state.requests = []
    const body = { requestId: randomUUID(), connectionId: await shownAccount(client, setup.integrationId), headSha: one.sha, action: { kind: 'merge', method: 'merge' } }
    const script = createClient()
    assert.equal((await script.request('POST', `/pull-requests/${id}/actions`, body, headers)).status, 403)
    assert.equal((await script.request('GET', `/pull-requests/${id}/abilities`, undefined, headers)).status, 403)
    assert.equal((await script.request('GET', `/pull-requests/${id}/choices`, undefined, headers)).status, 403)
    assert.equal((await script.request('GET', `/repositories/${setup.repositoryId}/branches`, undefined, headers)).status, 403)
    assert.equal((await script.request('POST', '/pull-requests', { requestId: randomUUID(), connectionId: body.connectionId, repositoryId: setup.repositoryId, title: 'x', source: 'feature', target: 'main' }, headers)).status, 403)
    // What a form on another site could send with the person's cookie.
    const forged = await client.request('POST', `/pull-requests/${id}/actions`, body, { 'Content-Type': 'text/plain', Origin: 'https://evil.example' })
    assert.ok([400, 403, 415].includes(forged.status), String(forged.status))
    assert.deepEqual(setup.host.state.requests, [])
  })

  test('someone outside the workspace, or just removed from it, cannot act', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client: outsider } = await signUpOwner('Outside')
    await connectAccount(setup, outsider, ada)
    const { client: leaver, id: leaverId } = await addMember(setup, 'Leaving')
    await connectAccount(setup, leaver, ada)
    await setup.owner.delete(`/members/${leaverId}`)
    setup.host.state.requests = []
    assert.equal((await send(outsider, id, one.sha, { kind: 'comment', body: 'x' })).status, 404)
    assert.ok([401, 404].includes((await send(leaver, id, one.sha, { kind: 'comment', body: 'x' })).status))
    assert.deepEqual(setup.host.state.requests, [])
  })

  test('an actor cannot be made anywhere else', () => {
    const Constructor = ActorClient as unknown as new (...args: unknown[]) => unknown
    assert.throws(() => new Constructor(Symbol('actAs'), {}, 'token', null), /Only actAs/)
  })

  test('with two accounts, the chosen one is used and remembered', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Two accounts')
    const first = await connectAccount(setup, client, ada)
    await connectAccount(setup, client, cat)
    await client.request('PUT', `/pull-requests/${id}/account`, { connectionId: first })
    assert.equal((await client.get(`/pull-requests/${id}/abilities`)).body.account.name, 'ada')
    await send(client, id, one.sha, { kind: 'comment', body: 'x' }, randomUUID(), first)
    assert.equal(setup.host.state.writes[0].login, 'ada')
  })

  test('nothing is sent as another account than the one that was shown', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Switches')
    const asAda = await connectAccount(setup, client, ada)
    const asBen = await connectAccount(setup, client, ben)
    const choose = (connectionId: string) => client.request('PUT', `/pull-requests/${id}/account`, { connectionId })
    const shown = async () => (await client.get(`/pull-requests/${id}/abilities`)).body.account.connectionId
    await choose(asAda)
    assert.equal(await shown(), asAda)
    // Chosen in another tab, while this one still says ada.
    await choose(asBen)
    setup.host.state.requests = []
    for (const action of EVERYTHING) {
      const refused = await send(client, id, one.sha, action, randomUUID(), asAda)
      assert.deepEqual(refusal(refused), [409, 'account_changed'], JSON.stringify(action))
      assert.match(refused.body.error.message, /has changed to ben .*Nothing was sent/)
    }
    const open = (connectionId?: string) =>
      client.post('/pull-requests', { requestId: randomUUID(), connectionId, repositoryId: setup.repositoryId, title: 'x', source: 'feature', target: 'main' })
    assert.deepEqual(refusal(await open(asAda)), [409, 'account_changed'])
    assert.deepEqual(setup.host.state.requests, [], 'not one request reached the host')
    assert.deepEqual((await client.get('/pull-requests/actions')).body, [], 'and nothing is recorded as done')

    // Leaving it out is not a way around it.
    assert.equal((await open()).status, 400)
    const unnamed = await client.post(`/pull-requests/${id}/actions`, { requestId: randomUUID(), headSha: one.sha, action: { kind: 'merge', method: 'merge' } })
    assert.equal(unnamed.status, 400)
    assert.deepEqual(setup.host.state.writes, [])

    // Having seen which one it is now, it goes out as that one.
    assert.equal((await send(client, id, one.sha, { kind: 'merge', method: 'merge' }, randomUUID(), await shown())).status, 200)
    assert.deepEqual(setup.host.state.writes.map(({ login }) => login), ['ben'])
  })

  test('an account that was disconnected, or is someone else\'s, is not replaced by another', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Disconnects')
    await connectAccount(setup, client, ada)
    const shown = await connectAccount(setup, client, cat)
    await client.request('PUT', `/pull-requests/${id}/account`, { connectionId: shown })
    await client.delete(`/connections/${shown}`)
    const { client: other } = await addMember(setup, 'Other')
    const theirs = await connectAccount(setup, other, ben)
    setup.host.state.requests = []
    for (const connectionId of [shown, theirs, setup.connectionId]) {
      const refused = await send(client, id, one.sha, { kind: 'comment', body: 'x' }, randomUUID(), connectionId)
      assert.deepEqual(refusal(refused), [409, 'account_changed'])
      assert.ok(!refused.body.error.message.includes('ben'))
    }
    assert.deepEqual(setup.host.state.requests, [])
  })

  test('a repeated press is recognised after switching accounts, and not said to be unsent', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Repeats')
    const asAda = await connectAccount(setup, client, ada)
    const asBen = await connectAccount(setup, client, ben)
    const choose = (connectionId: string) => client.request('PUT', `/pull-requests/${id}/account`, { connectionId })
    await choose(asAda)
    const requestId = randomUUID()
    assert.equal((await send(client, id, one.sha, { kind: 'comment', body: 'Once' }, requestId, asAda)).status, 200)
    await choose(asBen)
    for (const shown of [asAda, asBen]) {
      assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'Once' }, requestId, shown)), [409, 'already_sent'])
    }
    assert.equal(one.comments.length, 1)
  })
})

for (const kind of ['github', 'gitlab', 'forgejo'] as const) {
  describe(`acting at ${kind}`, () => {
    let setup: Setup
    let host: CodeHostStandIn
    let client: Client
    let connectionId = ''
    let one: StandInPull
    let id = ''
    const go = (action: object, headSha = one.sha) => send(client, id, headSha, action)
    const start = async (given: Partial<StandInPull> = {}) => void ({ one, id } = await fresh(setup, given))
    const abilities = async () => (await client.get(`/pull-requests/${id}/abilities`)).body

    before(async () => {
      setup = setups[kind]
      host = setup.host
      ;({ client } = await addMember(setup, 'Actor'))
      connectionId = await connectAccount(setup, client, ada)
      // So that the host knows them.
      host.createToken(ben, [])
      host.createToken(cat, [])
    })
    beforeEach(() => start())

    test('comment, then change and delete your own but nobody else\'s', async () => {
      one.comments.push(comment(ben, 'Theirs'))
      const done = await go({ kind: 'comment', body: 'Mine' })
      assert.deepEqual([done.status, done.body.result], [200, 'done'], JSON.stringify(done.body))
      assert.equal(host.state.writes.at(-1)!.login, 'ada')
      const list = async () => (await client.get(`/pull-requests/${id}/conversation`)).body.comments
      const [theirs, mine] = await list()
      assert.equal(mine.body, 'Mine')
      assert.equal((await go({ kind: 'edit_comment', commentId: mine.id, body: 'Better' })).status, 200)
      assert.equal((await list())[1].body, 'Better')
      const before = host.state.writes.length
      assert.equal((await go({ kind: 'edit_comment', commentId: theirs.id, body: 'Forged' })).status, 403)
      assert.equal((await go({ kind: 'delete_comment', commentId: theirs.id })).status, 403)
      assert.equal(host.state.writes.length, before, 'neither was sent')
      assert.equal((await go({ kind: 'delete_comment', commentId: mine.id })).status, 200)
      assert.equal((await list()).length, 1)
    })

    test('a comment of another pull request cannot be changed through this one', async () => {
      const two = pull({ repoId: 1, number: 2, author: ada })
      two.comments.push(comment(ada, 'Elsewhere'))
      host.state.pulls.push(two)
      await sync(setup)
      const wrong = { github: `issue:${two.comments[0].id}`, gitlab: `d${two.comments[0].id}:${two.comments[0].id}`, forgejo: `issue:${two.comments[0].id}` }[kind]
      assert.equal((await go({ kind: 'delete_comment', commentId: wrong })).status, 404)
      assert.equal((await go({ kind: 'delete_comment', commentId: '../../2' })).status, 404)
      assert.deepEqual(host.state.writes, [])
    })

    test('a review carries its line comments, about the commit that was read', async () => {
      const done = await go({
        kind: 'review', verdict: 'request_changes', body: 'Almost',
        comments: [{ path: 'src/greet.ts', side: 'new', line: 3, body: 'Why?' }, { path: 'src/greet.ts', side: 'old', line: 2, body: 'Gone?' }],
      })
      assert.deepEqual([done.status, done.body.result], [200, 'done'], JSON.stringify(done.body))
      const talk = (await client.get(`/pull-requests/${id}/conversation`)).body
      assert.deepEqual(talk.threads.map((thread: any) => [thread.path, thread.side, thread.line, thread.comments[0].body]).sort(), [
        ['src/greet.ts', 'new', 3, 'Why?'], ['src/greet.ts', 'old', 2, 'Gone?'],
      ])
      assert.equal(done.body.pullRequest.reviewState, 'changes_requested')
      if (kind !== 'gitlab') assert.equal(host.state.writes[0].body.commit_id, one.sha)
    })

    test('a comment on a line that is not in the changes is refused before anything is sent', async () => {
      const review = (place: object) => go({ kind: 'review', verdict: 'comment', body: '', comments: [{ path: 'src/greet.ts', side: 'new', line: 2, body: 'x', ...place }] })
      for (const place of [{ line: 99 }, { path: 'src/other.ts' }, { line: 2, startLine: 3 }]) assert.equal((await review(place)).status, 400, JSON.stringify(place))
      assert.deepEqual(host.state.writes, [])
    })

    test('approving counts for the commit that was read, and not for a newer one', async () => {
      const seen = one.sha
      Object.assign(one, { sha: newSha() })
      assert.deepEqual(refusal(await go({ kind: 'review', verdict: 'approve', body: '', comments: [] }, seen)), [409, 'head_moved'])
      assert.deepEqual(host.state.writes, [])
      const done = await go({ kind: 'review', verdict: 'approve', body: '', comments: [] })
      assert.equal(done.body.pullRequest.reviewState, 'approved')
      assert.equal(one.reviews[0].commit, one.sha)
    })

    test('merging a version nobody has seen is refused by Sprout, and by the host', async () => {
      const seen = one.sha
      Object.assign(one, { sha: newSha() })
      assert.deepEqual(refusal(await go({ kind: 'merge', method: 'merge' }, seen)), [409, 'head_moved'])
      assert.deepEqual(host.state.writes, [])

      // Pushed after Sprout looked and before the host acted.
      host.state.beforeWrite = () => void (one.sha = newSha())
      const late = await go({ kind: 'merge', method: 'merge' })
      host.state.beforeWrite = null
      if (late.status === 200) {
        assert.equal(late.body.result, 'pending')
        const followed = await client.get(`/pull-requests/${id}/actions/${late.body.actionId}`)
        assert.equal(followed.body.result, 'refused')
      } else assert.deepEqual(refusal(late), [409, 'refused'])
      assert.equal(one.merged, false)
      assert.equal(await statusOf(connectionId), 'active')
    })

    test('merging works, and options to skip rules are never passed on', async () => {
      const done = await go({ kind: 'merge', method: 'squash', title: 'Greet people (#1)', message: 'Because', bypass_rules: true, force_merge: true, delete_branch_after_merge: true })
      assert.deepEqual([done.status, done.body.result, done.body.pullRequest.state], [200, 'done', 'merged'], JSON.stringify(done.body))
      assert.equal(one.endedBy!.login, 'ada')
      const [write] = host.state.writes
      assert.ok(JSON.stringify(write.body).includes(one.sha))
      assert.ok(!/bypass|force|delete_branch|skip/.test(JSON.stringify(host.state.writes)))
      const row = await lastAction()
      assert.deepEqual([row.action, row.result, row.accountName, row.headSha, row.repositoryName, row.number], ['merge', 'done', 'ada', one.sha, 'acme/website', 1])
      // Already merged: a second press changes nothing.
      assert.equal((await go({ kind: 'merge', method: 'merge' })).status, 409)
    })

    test('one press is one action, however often it arrives', async () => {
      const requestId = randomUUID()
      const results = await Promise.all([1, 2, 3, 4].map(() => send(client, id, one.sha, { kind: 'comment', body: 'Once' }, requestId)))
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409, 409, 409])
      assert.equal(host.state.writes.length, 1)
      assert.equal(one.comments.length, 1)
      // The same id from someone else is a different press.
      assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'comment', body: 'Again' }, requestId)), [409, 'already_sent'])
    })

    test('two people merging at once merge once', async () => {
      const { client: other } = await addMember(setup, 'Also')
      await connectAccount(setup, other, ben)
      const results = await Promise.all([go({ kind: 'merge', method: 'merge' }), send(other, id, one.sha, { kind: 'merge', method: 'merge' })])
      assert.ok(results.some(({ status }) => status === 200))
      assert.equal(one.merged, true)
      assert.equal((await pullRow(setup, 1)).state, 'merged')
    })

    test('without an answer nothing is sent again, and what is there now is shown', async () => {
      host.state.loseAnswers = true
      const lost = await go({ kind: 'comment', body: 'Hello?' })
      assert.deepEqual([lost.status, lost.body.result], [200, 'unknown'], JSON.stringify(lost.body))
      assert.match(lost.body.message, /did not answer in time/)
      assert.equal(host.state.writes.length, 1)
      assert.equal((await lastAction()).result, 'unknown')
      assert.match(lost.body.message, /What you see now is up to date/)
      assert.equal(lost.body.isFresh, true)
      const merged = await go({ kind: 'merge', method: 'merge' })
      assert.equal(host.state.writes.length, 2)
      // It is merged, and that can be seen. By whom is another matter.
      assert.deepEqual([merged.body.result, merged.body.pullRequest.state], ['unknown', 'merged'])
      assert.match(merged.body.message, /It is merged now, but .* has not confirmed that this was your doing/)
      const row = await lastAction()
      assert.deepEqual([row.action, row.result], ['merge', 'unknown'])
      const again = (await client.get(`/pull-requests/${id}/actions/${merged.body.actionId}`)).body
      assert.deepEqual([again.result, again.pullRequest.state], ['unknown', 'merged'])
    })

    test('a merge without an answer is not claimed when someone else merged it', async () => {
      host.state.loseAnswers = true
      // Theirs arrives first, so the host never carries out this one.
      host.state.beforeWrite = () => void Object.assign(one, { merged: true, state: 'closed', endedBy: ben, updated: new Date().toISOString() })
      host.state.refuseWrites = { status: 502 }
      const merged = await go({ kind: 'merge', method: 'merge' })
      host.state.beforeWrite = null
      assert.equal(one.endedBy!.login, 'ben')
      assert.deepEqual([merged.body.result, merged.body.pullRequest.state], ['unknown', 'merged'], JSON.stringify(merged.body))
      assert.match(merged.body.message, /someone else may have merged it/)
      assert.equal((await lastAction()).result, 'unknown')
    })

    test('without an answer or a new reading, nothing is said to be up to date', async () => {
      host.state.loseAnswers = true
      host.state.beforeWrite = () => void (host.state.outage = 503)
      const lost = await go({ kind: 'merge', method: 'merge' })
      Object.assign(host.state, { beforeWrite: null, outage: null })
      assert.deepEqual([lost.status, lost.body.result, lost.body.isFresh], [200, 'unknown', false], JSON.stringify(lost.body))
      assert.doesNotMatch(lost.body.message, /is up to date/)
      assert.match(lost.body.message, /could not be read either, so what you see may be out of date\. Check at .* before trying again/)
      assert.equal(lost.body.pullRequest.state, 'open', 'what was known before')
      assert.equal(host.state.writes.length, 1)
    })

    test('a refusal is an answer: it is explained, recorded and does not break the connection', async () => {
      for (const status of [403, 404, 405, 409, 422]) {
        host.state.refuseWrites = { status }
        const refused = await go({ kind: 'merge', method: 'merge' })
        assert.ok(refused.status >= 400 && refused.status < 500, `${status}: ${JSON.stringify(refused)}`)
        assert.equal(refused.body.error.code, 'refused')
        assert.equal(await statusOf(connectionId), 'active')
        assert.equal((await lastAction()).result, 'refused')
      }
      assert.equal(one.merged, false)
    })

    test('ask for a review and take it back', async () => {
      await go({ kind: 'request_reviewers', add: [{ id: '13', name: 'cat' }], remove: [] })
      assert.deepEqual(one.requested.map(({ login }) => login), ['cat'])
      const back = await go({ kind: 'request_reviewers', add: [], remove: [{ id: '13', name: 'cat' }] })
      assert.deepEqual(back.body.pullRequest.reviewers, [])
      const { reviewers, labels } = (await client.get(`/pull-requests/${id}/choices`)).body
      assert.ok(reviewers.some(({ name }: any) => name === 'cat'))
      assert.deepEqual(labels, ['bug', 'docs'])
    })

    test('draft, ready, edit, labels, close and reopen', async () => {
      const state = async (action: object) => {
        const done = await go(action)
        assert.equal(done.status, 200, JSON.stringify([action, done.body]))
        return done.body.pullRequest
      }
      assert.equal((await state({ kind: 'draft' })).state, 'draft')
      assert.equal((await state({ kind: 'ready' })).state, 'open')
      assert.equal((await state({ kind: 'edit', title: 'Greet everyone', description: 'For ENG-1' })).title, 'Greet everyone')
      assert.equal(one.body, 'For ENG-1')
      assert.deepEqual((await state({ kind: 'labels', labels: ['docs'] })).labels, ['docs'])
      assert.equal((await state({ kind: 'close' })).state, 'closed')
      assert.equal((await state({ kind: 'reopen' })).state, 'open')
    })

    test('merging by itself can be switched on and off', async () => {
      host.state.blocked = true
      assert.equal((await go({ kind: 'enable_auto_merge', method: 'squash' })).body.pullRequest.autoMerge, true)
      assert.equal(one.merged, false)
      assert.ok(JSON.stringify(host.state.writes[0].body).includes(one.sha))
      assert.equal((await go({ kind: 'disable_auto_merge' })).body.pullRequest.autoMerge, false)
    })

    test('bring the branch up to date, and run failed checks again', async () => {
      one.behind = true
      assert.ok((await abilities()).abilities.can.update_branch)
      assert.equal((await go({ kind: 'update_branch' })).status, 200)
      assert.equal(one.behind, false)
      assert.equal((await go({ kind: 'rerun_checks' }, one.sha)).status, kind === 'gitlab' ? 200 : 400)
      one.checks = [{ name: 'test', state: 'failure' }]
      assert.equal((await go({ kind: 'rerun_checks' })).status, 200)
      assert.ok(host.state.reruns.length > 0)
    })

    test('open one between two branches', async () => {
      const list = (await client.get(`/repositories/${setup.repositoryId}/branches`)).body
      assert.deepEqual([list.branches, list.defaultBranch], [['main', 'feature'], 'main'])
      assert.deepEqual(list.account, { connectionId, name: 'ada' })
      const open = (changes = {}) => client.post('/pull-requests', { requestId: randomUUID(), connectionId: list.account.connectionId, repositoryId: setup.repositoryId, title: 'New one', description: 'ENG-1', source: 'feature', target: 'main', ...changes })
      for (const source of ['main', '../main', 'a..b', '-x', 'a b', 'x?y=1', '']) assert.equal((await open({ source })).status, 400, source)
      assert.deepEqual(host.state.writes, [])
      const made = await open({ draft: true })
      assert.equal(made.status, 201, JSON.stringify(made.body))
      const shown = (await client.get(`/pull-requests/${made.body.id}`)).body
      assert.deepEqual([shown.number, shown.state, shown.author.name], [2, 'draft', 'ada'])
      // The host has one for that branch already.
      assert.deepEqual(refusal(await open()), [409, 'refused'])
    })

    test('what is offered follows from who you are and how things stand', async () => {
      const theirs = (await abilities()).abilities
      assert.deepEqual([Boolean(theirs.can.approve), theirs.can.merge], [true, { reason: null }])
      assert.equal(theirs.headSha, one.sha)
      assert.deepEqual(theirs.mergeMethods.map(({ method }: any) => method), ['merge', 'squash'])
      one.draft = true
      assert.match((await abilities()).abilities.can.merge.reason, /draft/)
      Object.assign(one, { draft: false, conflicts: true })
      assert.match((await abilities()).abilities.can.merge.reason, /conflicts/)

      await start({ author: ada })
      const own = (await abilities()).abilities
      assert.equal(own.can.approve, undefined)
      assert.ok(own.can.review && own.can.close)

      // Can read, but not write.
      const { client: guest } = await addMember(setup, 'Guest')
      await connectAccount(setup, guest, cat)
      const few = (await guest.get(`/pull-requests/${id}/abilities`)).body.abilities
      assert.ok(few.can.comment && few.can.approve)
      for (const action of ['merge', 'close', 'update_branch', 'labels', 'enable_auto_merge', 'rerun_checks']) assert.equal(few.can[action], undefined, action)
    })

    test('an administrator can turn actions off, whatever the page still shows', async () => {
      await admin.patch(`/admin/integrations/${setup.integrationId}`, { actionsEnabled: false })
      host.state.requests = []
      for (const action of EVERYTHING) assert.deepEqual(refusal(await go(action)), [403, 'actions_off'])
      assert.equal((await abilities()).problem, 'off')
      assert.deepEqual(host.state.requests, [])
      await admin.patch(`/admin/integrations/${setup.integrationId}`, { actionsEnabled: true })
    })

    test('your own actions are not news to you', async () => {
      await start({ author: ada })
      await go({ kind: 'close' })
      await sync(setup)
      const inbox = (await client.get('/notifications?include=pull_requests')).body
      assert.ok(!inbox.some((item: any) => item.event === 'closed'))
    })
  })
}

describe('threads', () => {
  for (const kind of ['github', 'gitlab'] as const) {
    test(`answer and resolve one at ${kind}, but not one of another pull request`, async () => {
      const setup = setups[kind]
      const { one, id } = await fresh(setup)
      const { client } = await addMember(setup, 'Talker')
      await connectAccount(setup, client, ada)
      const thread = { path: 'src/greet.ts', line: 2, side: 'new' as const, resolved: false, outdated: false }
      one.threads.push({ ...thread, id: 't1', comments: [comment(ben, 'Why?')] })
      const two = pull({ repoId: 1, number: 2, author: ben, threads: [{ ...thread, id: 't2', comments: [comment(ben, 'Other')] }] })
      setup.host.state.pulls.push(two)
      const go = (action: object) => send(client, id, one.sha, action)
      assert.equal((await go({ kind: 'reply', threadId: 't1', body: 'Because' })).status, 200)
      assert.equal(one.threads[0].comments[1].body, 'Because')
      assert.equal((await go({ kind: 'resolve', threadId: 't1', resolved: true })).status, 200)
      assert.equal(one.threads[0].resolved, true)
      assert.equal((await go({ kind: 'resolve', threadId: 't1', resolved: false })).status, 200)
      assert.equal(one.threads[0].resolved, false)
      assert.equal((await go({ kind: 'resolve', threadId: 't2', resolved: true })).status, 404)
      assert.equal((await go({ kind: 'reply', threadId: 't2', body: 'x' })).status, 404)
      assert.equal(two.threads[0].resolved, false)
    })
  }

  test('Forgejo cannot do either, and says where to go instead', async () => {
    const setup = setups.forgejo
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Talker')
    await connectAccount(setup, client, ada)
    assert.deepEqual((await client.get(`/pull-requests/${id}/abilities`)).body.abilities.elsewhere, ['reply', 'resolve'])
    setup.host.state.version = '15.0.3'
    assert.deepEqual((await client.get(`/pull-requests/${id}/abilities`)).body.abilities.elsewhere, ['reply', 'resolve', 'rerun_checks'])
    assert.deepEqual(refusal(await send(client, id, one.sha, { kind: 'reply', threadId: 't1', body: 'x' })), [400, 'unsupported'])
    assert.deepEqual(setup.host.state.writes, [])
  })
})

describe('GitLab reviews, which take several requests', () => {
  let setup: Setup
  let client: Client
  before(async () => {
    setup = setups.gitlab
    ;({ client } = await addMember(setup, 'Several'))
    await connectAccount(setup, client, ada)
  })
  const comments = [{ path: 'src/greet.ts', side: 'new', line: 2, body: 'Hm' }]

  test('comments that were published while the approval failed are reported as exactly that', async () => {
    const { one, id } = await fresh(setup)
    setup.host.state.refuseWrites = { status: 401 + 2, path: /approve$/ }
    const done = await send(client, id, one.sha, { kind: 'review', verdict: 'approve', body: 'Good', comments })
    assert.equal(done.body.result, 'partial')
    assert.match(done.body.message, /comments were published, but GitLab did not accept the approval/)
    assert.equal(one.threads.length, 1)
    assert.equal((await lastAction()).result, 'partial')
  })

  test('drafts written at GitLab are never published by accident', async () => {
    const { one, id } = await fresh(setup)
    one.drafts.push({ id: 1, user: ada, note: 'Not ready to say this' })
    const refused = await send(client, id, one.sha, { kind: 'review', verdict: 'comment', body: '', comments })
    assert.match(refused.body.error.message, /unsent draft comments/)
    assert.deepEqual(setup.host.state.writes, [])
    assert.equal(one.drafts.length, 1)
  })

  test('when publishing fails, nothing is left behind', async () => {
    const { one, id } = await fresh(setup)
    setup.host.state.refuseWrites = { status: 403, path: /bulk_publish$/ }
    assert.equal((await send(client, id, one.sha, { kind: 'review', verdict: 'comment', body: '', comments })).status, 403)
    assert.deepEqual(one.drafts, [])
  })

  test('actions are off until an administrator turns them on', async () => {
    const added = await setUp('gitlab', admin)
    const [row] = await db.select().from(integrations).where(eq(integrations.id, added.integrationId))
    assert.equal(row.actionsEnabled, null)
    const shown = (await admin.get('/admin/integrations')).body.integrations.find((one: any) => one.id === added.integrationId)
    assert.deepEqual([shown.actionsEnabled, shown.actionsProven], [false, false])
    await added.host.stop()
  })
})

describe('stacks at GitHub', () => {
  let setup: Setup
  let client: Client
  let layers: StandInPull[]
  let id: string
  before(async () => {
    setup = setups.github
    client = (await addMember(setup, 'Stacker')).client
    await connectAccount(setup, client, ada)
  })
  /** main <- #1 <- #2 <- #3, looked at from #3. */
  beforeEach(async () => {
    const { one } = await fresh(setup)
    layers = [one, ...[2, 3].map((number) => pull({ repoId: 1, number, author: ben, target: `branch-${number - 1}`, created: one.created, updated: one.updated }))]
    setup.host.state.pulls.push(...layers.slice(1))
    setup.host.state.stacks = [{ number: 7, base: 'main', pulls: [1, 2, 3] }]
    await sync(setup)
    id = (await pullRow(setup, 3)).id
    setup.host.state.requests = []
  })
  const abilities = async (of = id) => (await client.get(`/pull-requests/${of}/abilities`)).body.abilities
  const seen = () => ({ base: 'main', below: [layers[1], layers[0]].map(({ number, sha }) => ({ number, headSha: sha })) })
  const go = (action: object) => send(client, id, layers[2].sha, { kind: 'merge', method: 'merge', ...action })
  const merged = () => layers.map((layer) => layer.merged)

  test('every layer that would be merged is listed, from the top down, with how it stands', async () => {
    layers[0].checks = [{ name: 'test', state: 'failure' }]
    const { stack, can } = await abilities()
    assert.equal(stack.base, 'main')
    assert.deepEqual(stack.below.map((layer: any) => [layer.number, layer.title, layer.headSha, layer.reason]), [[2, 'Change 2', layers[1].sha, null], [1, 'Greet people', layers[0].sha, null]])
    assert.match(stack.below[1].note, /not required/)
    assert.deepEqual(can.merge, { reason: null })
    layers[0].draft = true
    assert.match((await abilities()).can.merge.reason, /^#1 would be merged too, and is not ready: It is still a draft/)
    // The bottom one takes nothing with it, and neither does what is already merged count.
    assert.equal((await abilities((await pullRow(setup, 1)).id)).stack, null)
    Object.assign(layers[0], { draft: false, merged: true, state: 'closed' })
    layers[1].target = 'main'
    assert.deepEqual((await abilities()).stack.below.map(({ number }: any) => number), [2])
  })

  for (const kind of ['merge', 'enable_auto_merge']) {
    test(`${kind}: only what the person was shown is sent`, async () => {
      const shown = seen()
      const wrong = {
        'nothing said about a stack': undefined,
        'one missing': { ...shown, below: shown.below.slice(1) },
        'another order': { ...shown, below: [...shown.below].reverse() },
        'another branch': { ...shown, base: 'release' },
      }
      for (const [name, stack] of Object.entries(wrong)) assert.deepEqual(refusal(await go({ kind, stack })), [409, 'stack_changed'], name)
      layers[0].sha = newSha()
      assert.deepEqual(refusal(await go({ kind, stack: shown })), [409, 'stack_changed'], 'a push to the bottom one')
      setup.host.state.stacks = []
      assert.deepEqual(refusal(await go({ kind, stack: seen() })), [409, 'stack_changed'], 'no longer a stack')
      assert.deepEqual(setup.host.state.writes, [])
      assert.equal((await lastAction()).result, 'refused')
    })
  }

  test('merging merges them all, and auto-merge covers them all', async () => {
    const auto = await go({ kind: 'enable_auto_merge', stack: seen() })
    assert.equal(auto.status, 200, JSON.stringify(auto.body))
    assert.deepEqual(layers.map(({ autoMerge }) => autoMerge), [true, true, true])
    const done = await go({ stack: seen() })
    assert.deepEqual([done.status, done.body.result], [200, 'done'], JSON.stringify(done.body))
    assert.deepEqual(merged(), [true, true, true])
    const sent = setup.host.state.writes.at(-1)!
    assert.match(sent.path, /\/pulls\/3\/merge-async$/)
    assert.deepEqual(sent.body, { sha: layers[2].sha, merge_method: 'merge' })
  })

  test('a draft further down stops it before anything is sent', async () => {
    layers[1].draft = true
    assert.deepEqual(refusal(await go({ stack: seen() })), [409, 'refused'])
    assert.deepEqual(setup.host.state.writes, [])
  })

  test('when the layers cannot be told for certain, nothing is merged', async () => {
    const { state } = setup.host
    const broken: [string, () => void][] = [
      ['one not built on the one below', () => void (layers[1].target = 'elsewhere')],
      ['the wrong way round', () => void (state.stacks = [{ number: 7, base: 'main', pulls: [3, 2, 1] }])],
      ['in two stacks', () => void (state.stacks = [7, 8].map((number) => ({ number, base: 'main', pulls: [1, 2, 3] })))],
    ]
    for (const [name, change] of broken) {
      change()
      const { stack, can } = await abilities()
      assert.equal(stack, null, name)
      assert.match(can.merge.reason, /cannot tell which other pull requests/, name)
      assert.ok(can.comment, 'the rest still works')
      assert.deepEqual(refusal(await go({ stack: seen() })), [409, 'refused'], name)
      layers[1].target = 'branch-1'
      state.stacks = [{ number: 7, base: 'main', pulls: [1, 2, 3] }]
    }
    assert.deepEqual(state.writes, [])
  })

  // The stand-in answers a "refused" 200 with something that is not a list.
  for (const [name, status] of [['refused', 403], ['not found', 404], ['down', 502], ['malformed', 200]] as const) {
    test(`stacks ${name}: only what could have others below it has to wait`, async () => {
      const { state } = setup.host
      const [bottom, , top] = layers
      const bottomId = (await pullRow(setup, 1)).id
      const isOff = async (of: string, why: string) => {
        const { stack, can } = await abilities(of)
        assert.equal(stack, null, why)
        assert.ok(can.merge.reason, why)
        const { sha } = of === id ? top : bottom
        for (const kind of ['merge', 'enable_auto_merge']) assert.notEqual((await send(client, of, sha, { kind, method: 'merge' })).status, 200, `${kind}: ${why}`)
      }
      state.refusal = (path) => (path.endsWith('/stacks') ? status : null)
      try {
        await isOff(id, 'the top of a stack')
        state.stacks = []
        await isOff(id, 'in no stack that GitHub tells of, but on the branch of another one')
        layers[1].state = 'closed'
        await isOff(id, 'on the branch of a closed one, which could have open ones below')
        layers[1].state = 'open'
        // Everything can end in another branch than the default one, which is then a layer itself.
        const release = pull({ repoId: 1, number: 4, author: ben, source: 'main', target: 'release' })
        state.pulls.push(release)
        await isOff(bottomId, 'on the default branch, which is the branch of another one')
        state.pulls.pop()
        state.refusal = (path) => (path.endsWith('/stacks') ? status : path.endsWith('/pulls') ? 502 : null)
        await isOff(bottomId, 'the other pull requests cannot be read either')
        assert.deepEqual(state.writes, [])

        state.refusal = (path) => (path.endsWith('/stacks') ? status : null)
        state.stacks = [{ number: 7, base: 'main', pulls: [1, 2, 3] }]
        assert.deepEqual((await abilities(bottomId)).can.merge, { reason: null }, 'the bottom of a stack')
        state.stacks = []
        assert.deepEqual((await abilities(bottomId)).can.merge, { reason: null }, 'an ordinary one')
        assert.equal((await send(client, bottomId, bottom.sha, { kind: 'merge', method: 'merge' })).body.result, 'done')
        assert.deepEqual(merged(), [true, false, false])
      } finally {
        state.refusal = null
      }
    })
  }

  test('the older way of merging is never used for a stack, but still is where there are none', async () => {
    const { state } = setup.host
    state.refuseWrites = { status: 404, path: /merge-async$/ }
    assert.equal((await go({ stack: seen() })).status, 404)
    assert.deepEqual([merged(), state.writes.length], [[false, false, false], 1])
    state.stacks = null
    // Not finding any stacks does not prove that there are none, so one on the branch of another has to wait.
    assert.match((await abilities()).can.merge.reason, /cannot tell which other pull requests/)
    assert.deepEqual(refusal(await go({})), [409, 'refused'])
    const bottomId = (await pullRow(setup, 1)).id
    assert.equal((await abilities(bottomId)).can.merge.reason, null)
    assert.equal((await send(client, bottomId, layers[0].sha, { kind: 'merge', method: 'merge' })).body.result, 'done')
    assert.deepEqual(merged(), [true, false, false])
  })
})

describe('GitHub', () => {
  test('a merge still going on is not counted as done because it is merged by then', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Overtaken')
    await connectAccount(setup, client, ada)
    setup.host.state.holdMerges = true
    const started = await send(client, id, one.sha, { kind: 'merge', method: 'merge' })
    assert.equal(started.body.result, 'pending')
    // Someone merges it at GitHub itself, and Sprout notices in the background.
    Object.assign(one, { merged: true, state: 'closed', endedBy: ben, updated: new Date(Date.now() + 1000).toISOString() })
    await sync(setup)
    assert.equal((await pullRow(setup, 1)).state, 'merged')
    assert.equal((await lastAction()).result, 'unknown')
    const path = `/pull-requests/${id}/actions/${started.body.actionId}`
    const asked = (await client.get(path)).body
    assert.deepEqual([asked.result, asked.pullRequest.state, asked.pullRequest.isMerging], ['pending', 'merged', false])
    assert.match(asked.message, /someone else may have merged it/)
    // Only what GitHub says about this very merge settles it.
    setup.host.state.holdMerges = false
    assert.equal((await client.get(path)).body.result, 'done')
    assert.equal((await lastAction()).result, 'done')
  })

  test('a merge that takes a while is followed to its end', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Patient')
    await connectAccount(setup, client, ada)
    setup.host.state.holdMerges = true
    const started = await send(client, id, one.sha, { kind: 'merge', method: 'merge' })
    assert.deepEqual([started.body.result, started.body.pullRequest.isMerging], ['pending', true])
    const path = `/pull-requests/${id}/actions/${started.body.actionId}`
    assert.equal((await client.get(path)).body.result, 'pending')
    // It is theirs to follow, and nobody else's.
    assert.equal((await setup.owner.get(path)).status, 404)
    setup.host.state.pendingMerge!.run()
    setup.host.state.holdMerges = false
    const ended = (await client.get(path)).body
    assert.deepEqual([ended.result, ended.pullRequest.state, ended.pullRequest.isMerging], ['done', 'merged', false])
  })

  test('through the app: reading in the background, acting as a person, and saying who must approve what', async () => {
    const setup = await setUp('github', admin, { show: false })
    const { host, owner, integrationId } = setup
    const { app, client: credentials } = host.state
    const secrets = { clientSecret: credentials.secret, privateKey: app.pem, webhookSecret: app.webhookSecret }
    await db
      .update(integrations)
      .set({ config: { clientId: credentials.id, appId: String(app.id), appSlug: app.slug }, secrets: sealIntegration(integrationId, secrets) })
      .where(eq(integrations.id, integrationId))
    const all = { metadata: 'read', contents: 'write', pull_requests: 'write', actions: 'write', issues: 'read', checks: 'read', statuses: 'read' }
    host.state.installations.push({ id: 77, account: { id: 900, login: 'acme' }, suspended: false, repositoryIds: [1, 2], members: ['ada'], permissions: all })
    Object.assign(host.state, { appPermissions: all, visitor: ada })
    const asPath = (address: string) => new URL(address).pathname.replace(/^\/api/, '') + new URL(address).search
    const signIn = async (who: Client, body: object) => {
      const { redirectTo } = (await who.post('/connections/authorize', { integrationId, ...body })).body
      const visited = await fetch(redirectTo, { redirect: 'manual' })
      return new URL((await who.get(asPath(visited.headers.get('location')!))).location!, 'http://sprout').searchParams
    }
    const setupId = (await signIn(owner, { owner: 'workspace' })).get('setup')
    const connected = await owner.post(`/connections/setup/${setupId}`, { installationId: '77', repositoryIds: ['1'] })
    assert.equal(connected.status, 201, JSON.stringify(connected.body))
    setup.connectionId = connected.body.id
    const [shown] = (await owner.request('PUT', `/connections/${setup.connectionId}/repositories`, { repositoryIds: ['1'] })).body
    setup.repositoryId = shown.id

    // The app may write, but what works in the background was only given reading.
    const { one, id } = await fresh(setup)
    const background = [...host.state.tokens].filter(([token]) => token.startsWith('installation-'))
    assert.ok(background.length > 0)
    for (const [, { permissions }] of background) assert.deepEqual([...new Set(Object.values(permissions!))], ['read'])
    assert.deepEqual(host.state.writes, [])

    const { client } = await addMember(setup, 'Signs in')
    const connection = (await signIn(client, { owner: 'personal' })).get('connected')!
    // GitHub has ended the token early. It is renewed, and the comment is made once.
    for (const [token, { person }] of host.state.tokens) if (person?.id === ada.id && token.startsWith('access-')) host.state.tokens.delete(token)
    assert.equal((await send(client, id, one.sha, { kind: 'comment', body: 'Hello' })).status, 200)
    assert.equal(one.comments.length, 1)
    assert.equal(setup.host.state.writes[0].login, 'ada')
    assert.equal(await statusOf(connection), 'active')

    const lacking = async () => (await client.get(`/pull-requests/${id}/abilities`)).body.abilities
    // What the app may do is remembered for a moment. What the person may do is asked every time, as them.
    const asked = (path: RegExp) => host.state.requests.filter((request) => path.test(request.path)).length
    host.state.requests = []
    for (let times = 0; times < 2; times++) assert.ok((await lacking()).can.merge)
    assert.deepEqual([asked(/\/website\/installation$/), asked(/\/app$/), asked(/graphql$/)], [1, 1, 2])
    host.state.repos[0].writers = []
    assert.equal((await lacking()).can.merge, undefined)
    host.state.repos[0].writers = ['ada', 'ben']
    assert.deepEqual([asked(/\/website\/installation$/), asked(/graphql$/)], [1, 3])

    // An app made by an older version, and then an account that has not approved the change.
    const old = { metadata: 'read', contents: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' }
    host.state.installations[0].permissions = old
    // GitHub says so with an event, which is what makes Sprout ask again.
    forgetAppAnswers(randomUUID())
    assert.ok((await lacking()).can.merge)
    const event = JSON.stringify({ action: 'new_permissions_accepted', installation: { id: 77 } })
    const signature = `sha256=${createHmac('sha256', app.webhookSecret).update(event).digest('hex')}`
    const told = await createClient().request('POST', `/webhooks/${integrationId}`, JSON.parse(event), { 'X-GitHub-Event': 'installation', 'X-Hub-Signature-256': signature })
    assert.equal(told.status, 202, JSON.stringify(told.body))
    let found = await lacking()
    assert.deepEqual([found.can, found.missing.who], [{}, 'account'])
    assert.ok(found.missing.permissions.includes('Pull requests: read and write'))
    host.state.appPermissions = old
    found = await lacking()
    assert.equal(found.missing.who, 'administrator')
    const status = (await admin.get(`/admin/integrations/${integrationId}/app-status`)).body
    assert.ok(status.permissions.includes('Contents: read and write') && status.events.includes('check_run'))
    assert.equal(status.accounts[0].name, 'acme')
    assert.equal(status.hasWebhook, true)
    // Reading carries on as before.
    one.title = 'Still read'
    one.updated = new Date().toISOString()
    await sync(setup)
    assert.equal((await pullRow(setup, 1)).title, 'Still read')

    // Choosing fewer repositories stops showing the others.
    const again = (await signIn(owner, { owner: 'workspace', connectionId: setup.connectionId })).get('setup')
    await owner.post(`/connections/setup/${again}`, { installationId: '77', repositoryIds: ['2'] })
    assert.deepEqual((await owner.get('/repositories')).body, [])
    await host.stop()
  })
})

describe('afterwards', () => {
  test('people see what they did, and owners what everyone did, even after disconnecting', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Looks back')
    await connectAccount(setup, client, ada)
    await send(client, id, one.sha, { kind: 'comment', body: 'A secret plan' })
    const [mine] = (await client.get('/pull-requests/actions')).body
    assert.deepEqual([mine.action, mine.result, mine.account, mine.repository, mine.number], ['comment', 'done', 'ada', 'acme/website', 1])
    assert.ok(!JSON.stringify(mine).includes('secret plan'))
    assert.equal((await client.get('/pull-requests/actions?scope=workspace')).status, 403)
    assert.deepEqual((await setups.gitlab.owner.get('/pull-requests/actions?scope=workspace')).body.filter((row: any) => row.account === 'ada' && row.person === 'Looks back'), [])
    await db.delete(pullRequests).where(eq(pullRequests.id, id))
    const everyone = (await setup.owner.get('/pull-requests/actions?scope=workspace')).body
    assert.ok(everyone.some((row: any) => row.id === mine.id && row.person === 'Looks back' && row.pullRequestId === null))
  })

  test('there is a limit to how much one person can do', async () => {
    const setup = setups.github
    const { one, id } = await fresh(setup)
    const { client } = await addMember(setup, 'Eager')
    await connectAccount(setup, client, ada)
    const results = []
    for (let n = 0; n < 61; n++) results.push((await send(client, id, one.sha, { kind: 'reopen' })).status)
    assert.equal(results.filter((status) => status === 429).length, 1)
  })

  test('no answer repeats what a host said', () => {
    assert.ok(transcript.length > 100)
    for (const text of transcript) assert.ok(!/refused (Bearer|\{)|Bearer |pasted-|access-[0-9a-f]/.test(text), text)
  })

  test('every action was sent as somebody', async () => {
    const rows = await db.select().from(pullRequestActions).where(and(eq(pullRequestActions.accountName, 'reader')))
    assert.deepEqual(rows, [])
  })
})

test('a line is found by its number in either version', () => {
  const patch = '@@ -1,3 +1,4 @@ top\n same\n-old\n+new\n+more\n end\n@@ -10 +11,2 @@\n ten\n+eleven\n\\ No newline at end of file'
  assert.deepEqual(locate(patch, 'new', 1), { oldLine: 1, newLine: 1 })
  assert.deepEqual(locate(patch, 'old', 2), { oldLine: 2, newLine: null })
  assert.deepEqual(locate(patch, 'new', 3), { oldLine: null, newLine: 3 })
  assert.deepEqual(locate(patch, 'new', 4), { oldLine: 3, newLine: 4 })
  assert.deepEqual(locate(patch, 'new', 12), { oldLine: null, newLine: 12 })
  assert.equal(locate(patch, 'new', 7), null)
  assert.equal(locate(null, 'new', 1), null)
})
