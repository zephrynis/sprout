/** Events about pull requests: which are believed, and what they lead to. */
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type Client, closeDatabase, signUpOwner } from './helpers.ts'
import { pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, setUp, sync } from './pull-request-setup.ts'

const { app } = await import('../app.ts')
const { reencryptConnectionSecrets, sealIntegration } = await import('../connections/credentials.ts')
const { db } = await import('../db/client.ts')
const { integrations, repositories, syncJobs } = await import('../db/schema.ts')

let admin: Client
const setups = {} as Record<'github' | 'gitlab' | 'forgejo', Setup>
const one = pull({ repoId: 1, number: 1, author: ada })
const APP_SECRET = 'app-webhook-secret'

before(async () => {
  admin = (await signUpOwner('Admin')).client
  for (const kind of ['github', 'gitlab', 'forgejo'] as const) {
    setups[kind] = await setUp(kind, admin)
    setups[kind].host.state.pulls.push(one)
    await sync(setups[kind])
  }
  const { integrationId } = setups.github
  await db.update(integrations).set({ secrets: sealIntegration(integrationId, { webhookSecret: APP_SECRET }) }).where(eq(integrations.id, integrationId))
})
after(async () => {
  await Promise.all(Object.values(setups).map(({ host }) => host.stop()))
  await closeDatabase()
})
beforeEach(async () => {
  await db.delete(syncJobs)
})

const send = async (path: string, body: string, headers: Record<string, string>) =>
  (await app.request(`/api/webhooks/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })).status
const queued = async (setup: Setup) => (await db.select().from(syncJobs).where(eq(syncJobs.repositoryId, setup.repositoryId))).map(({ number }) => number)
const hmac = (secret: string | Buffer, body: string, encoding: 'hex' | 'base64' = 'hex') => createHmac('sha256', secret).update(body).digest(encoding)

describe('GitHub, through its app', () => {
  const deliver = (event: string, payload: object, secret = APP_SECRET) => {
    const body = JSON.stringify(payload)
    return send(setups.github.integrationId, body, { 'X-GitHub-Event': event, 'X-Hub-Signature-256': `sha256=${hmac(secret, body)}` })
  }
  const repository = { id: 1 }

  test('each kind of event leads to its pull request being read again', async () => {
    const events: [string, object][] = [
      ['pull_request', { repository, pull_request: { number: 1 } }],
      ['pull_request_review', { repository, pull_request: { number: 1 } }],
      ['issue_comment', { repository, issue: { number: 1, pull_request: { url: 'x' } } }],
      ['check_run', { repository, check_run: { head_sha: one.sha, pull_requests: [] } }],
      ['status', { repository, sha: one.sha }],
    ]
    for (const [event, payload] of events) {
      await db.delete(syncJobs)
      assert.equal(await deliver(event, payload), 202)
      assert.deepEqual(await queued(setups.github), [1], event)
    }
    const [row] = await db.select().from(repositories).where(eq(repositories.id, setups.github.repositoryId))
    assert.ok(row.lastEventAt)
  })

  test('forged events, and events about anything else, lead to nothing', async () => {
    assert.equal(await deliver('pull_request', { repository, pull_request: { number: 1 } }, 'guess'), 401)
    assert.equal(await deliver('issue_comment', { repository, issue: { number: 1 } }), 202)
    assert.equal(await deliver('pull_request', { repository: { id: 2 }, pull_request: { number: 1 } }), 202)
    assert.equal(await deliver('status', { repository, sha: 'unknown' }), 202)
    assert.equal(await deliver('push', { repository, pull_request: { number: 1 } }), 202)
    assert.equal(await deliver('pull_request', { nonsense: true }), 202)
    assert.deepEqual(await queued(setups.github), [])
  })

  test('its repositories cannot be given another secret', async () => {
    const { owner, repositoryId } = setups.github
    assert.equal((await owner.get(`/repositories/${repositoryId}/webhook`)).body.kind, 'app')
    assert.equal((await owner.request('PUT', `/repositories/${repositoryId}/webhook`, {})).status, 400)
    const body = JSON.stringify({ repository, pull_request: { number: 1 } })
    assert.equal(await send(`repositories/${repositoryId}`, body, { 'X-GitHub-Event': 'pull_request', 'X-Hub-Signature-256': `sha256=${hmac(APP_SECRET, body)}` }), 401)
  })
})

describe('GitLab, with its signing token', () => {
  const key = randomBytes(32)
  const deliver = (payload: object, { at = Math.floor(Date.now() / 1000), secret = key, signedAt = at }: { at?: number; secret?: Buffer; signedAt?: number } = {}) => {
    const body = JSON.stringify(payload)
    return send(`repositories/${setups.gitlab.repositoryId}`, body, {
      'webhook-id': 'msg_1',
      'webhook-timestamp': String(at),
      'webhook-signature': `v1,${hmac(randomBytes(32), body, 'base64')} v1,${hmac(secret, `msg_1.${signedAt}.${body}`, 'base64')}`,
    })
  }
  const merge = { object_kind: 'merge_request', project: { id: 1 }, object_attributes: { iid: 1 } }

  test('an owner pastes the token; before that nothing is believed', async () => {
    const { owner, repositoryId } = setups.gitlab
    assert.equal(await deliver(merge), 401)
    const path = `/repositories/${repositoryId}/webhook`
    assert.equal((await owner.request('PUT', path, { secret: 'plain' })).status, 400)
    const saved = await owner.request('PUT', path, { secret: `whsec_${key.toString('base64')}` })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.hasSecret, true)
    assert.ok(!JSON.stringify(saved.body).includes(key.toString('base64')))
    const { client: member } = await addMember(setups.gitlab, 'Mem')
    assert.equal((await member.get(path)).status, 403)
    assert.equal((await setups.forgejo.owner.get(path)).status, 404)
  })

  test('merge requests, comments and pipelines are understood', async () => {
    for (const payload of [
      merge,
      { object_kind: 'note', project: { id: 1 }, object_attributes: { id: 9 }, merge_request: { iid: 1 } },
      { object_kind: 'pipeline', project: { id: 1 }, object_attributes: { id: 9, sha: one.sha }, merge_request: null },
    ]) {
      await db.delete(syncJobs)
      assert.equal(await deliver(payload), 202)
      assert.deepEqual(await queued(setups.gitlab), [1], payload.object_kind)
    }
  })

  test('old, altered and wrongly signed events are refused', async () => {
    const now = Math.floor(Date.now() / 1000)
    assert.equal(await deliver(merge, { at: now - 301 }), 401)
    assert.equal(await deliver(merge, { at: now, signedAt: now - 1000 }), 401)
    assert.equal(await deliver(merge, { secret: randomBytes(32) }), 401)
    assert.deepEqual(await queued(setups.gitlab), [])
  })
})

describe('Forgejo, with a secret from Sprout', () => {
  let secret = ''
  const deliver = (payload: object, signature?: string) => {
    const body = JSON.stringify(payload)
    return send(`repositories/${setups.forgejo.repositoryId}`, body, { 'X-Forgejo-Signature': signature ?? hmac(secret, body) })
  }

  test('the secret is shown once and stored encrypted', async () => {
    const { owner, repositoryId } = setups.forgejo
    const made = (await owner.request('PUT', `/repositories/${repositoryId}/webhook`, {})).body
    secret = made.newSecret
    assert.match(secret, /^[0-9a-f]{64}$/)
    assert.match(made.url, new RegExp(`/api/webhooks/repositories/${repositoryId}$`))
    assert.ok(!JSON.stringify((await owner.get(`/repositories/${repositoryId}/webhook`)).body).includes(secret))
    const [row] = await db.select().from(repositories).where(eq(repositories.id, repositoryId))
    assert.match(row.secrets!, /^v1\./)
  })

  test('events about its own repository are believed, and no others', async () => {
    assert.equal(await deliver({ repository: { id: 1 }, pull_request: { number: 1 } }), 202)
    assert.deepEqual(await queued(setups.forgejo), [1])
    await db.delete(syncJobs)
    assert.equal(await deliver({ repository: { id: 1 }, issue: { number: 1 }, is_pull: true }), 202)
    assert.deepEqual(await queued(setups.forgejo), [1])
    await db.delete(syncJobs)
    assert.equal(await deliver({ repository: { id: 2 }, pull_request: { number: 1 } }), 202)
    assert.equal(await deliver({ repository: { id: 1 }, issue: { number: 1 } }), 202)
    assert.equal(await deliver({ repository: { id: 1 }, pull_request: { number: 1 } }, 'zz'), 401)
    assert.equal(await deliver({ repository: { id: 1 }, pull_request: { number: 1 } }, ''), 401)
    assert.deepEqual(await queued(setups.forgejo), [])
  })

  test('changing the encryption key keeps the secret working', async () => {
    const previous = process.env.SPROUT_SECRET_KEY!
    Object.assign(process.env, { SPROUT_SECRET_KEY: randomBytes(32).toString('base64'), SPROUT_SECRET_KEY_PREVIOUS: previous })
    await reencryptConnectionSecrets()
    delete process.env.SPROUT_SECRET_KEY_PREVIOUS
    assert.equal(await deliver({ repository: { id: 1 }, pull_request: { number: 1 } }), 202)
  })
})

test('unknown repositories answer like a wrong signature', async () => {
  for (const id of ['x', '00000000-0000-4000-8000-000000000000']) assert.equal(await send(`repositories/${id}`, '{}', {}), 401)
})
