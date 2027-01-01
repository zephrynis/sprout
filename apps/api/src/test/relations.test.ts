import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { issues } = await import('../db/schema.ts')

after(closeDatabase)

type Ref = { id: string; key: string; title: string; status: string }
type Event = { type: string; target: string | null; actor: { name: string } }

/** A workspace with a team and as many issues as asked for: ENG-1, ENG-2 and so on. */
async function setUp(count: number) {
  const owner = await signUpOwner()
  const team = await createTeam(owner.client)
  for (let number = 1; number <= count; number++) {
    await owner.client.post('/issues', { teamId: team.id, title: `Issue ${number}` })
  }
  return { ...owner, team }
}

const relate = (client: Client, key: string, other: string, type: string) => client.request('PUT', `/issues/${key}/relations/${other}`, { type })
const unrelate = (client: Client, key: string, other: string) => client.delete(`/issues/${key}/relations/${other}`)

/** The keys of the issues that one is blocked by, blocks and is related to. */
async function relations(client: Client, key: string) {
  const { blockedBy, blocking, related } = (await client.get(`/issues/${key}`)).body
  return [blockedBy, blocking, related].map((refs: Ref[]) => refs.map((ref) => ref.key))
}

/** What the history of an issue says about its relations, oldest first. */
async function history(client: Client, key: string) {
  const { activity } = (await client.get(`/issues/${key}`)).body
  return (activity as Event[]).filter(({ type }) => /_(added|removed)$/.test(type)).map(({ type, target }) => [type, target])
}

describe('relations between issues', () => {
  test('each shows on both issues, from its own side, and in the history of both', async () => {
    const { client } = await setUp(4)
    const { id } = (await client.get('/issues/ENG-2')).body
    const blocked = await relate(client, 'ENG-1', 'ENG-2', 'blocked_by')
    assert.equal(blocked.status, 200)
    assert.deepEqual(blocked.body.blockedBy, [{ id, key: 'ENG-2', title: 'Issue 2', status: 'todo' }])
    await relate(client, 'ENG-1', 'ENG-4', 'blocking')
    await relate(client, 'ENG-1', 'ENG-3', 'related')

    assert.deepEqual(await relations(client, 'ENG-1'), [['ENG-2'], ['ENG-4'], ['ENG-3']])
    assert.deepEqual(await relations(client, 'ENG-2'), [[], ['ENG-1'], []])
    assert.deepEqual(await relations(client, 'ENG-3'), [[], [], ['ENG-1']])
    assert.deepEqual(await relations(client, 'ENG-4'), [['ENG-1'], [], []])
    assert.deepEqual(await history(client, 'ENG-1'), [['blocked_by_added', 'ENG-2'], ['blocking_added', 'ENG-4'], ['related_added', 'ENG-3']])
    assert.deepEqual(await history(client, 'ENG-2'), [['blocking_added', 'ENG-1']])
    assert.deepEqual(await history(client, 'ENG-3'), [['related_added', 'ENG-1']])
    assert.deepEqual(await history(client, 'ENG-4'), [['blocked_by_added', 'ENG-1']])
  })

  test('two issues have one at most: another one takes its place, from either side', async () => {
    const { client } = await setUp(2)
    await relate(client, 'ENG-1', 'ENG-2', 'related')
    await relate(client, 'ENG-2', 'ENG-1', 'blocked_by')
    assert.deepEqual(await relations(client, 'ENG-1'), [[], ['ENG-2'], []])
    // The other way round, so they never wait for each other.
    await relate(client, 'ENG-1', 'ENG-2', 'blocked_by')
    assert.deepEqual(await relations(client, 'ENG-1'), [['ENG-2'], [], []])
    assert.deepEqual(await relations(client, 'ENG-2'), [[], ['ENG-1'], []])
  })

  test('setting what is there already, or removing what is not, changes nothing', async () => {
    const { client } = await setUp(2)
    assert.equal((await unrelate(client, 'ENG-1', 'ENG-2')).status, 200)
    await relate(client, 'ENG-1', 'ENG-2', 'related')
    const before = (await client.get('/issues/ENG-1')).body
    assert.deepEqual((await relate(client, 'ENG-1', 'ENG-2', 'related')).body, before)
    await relate(client, 'ENG-2', 'ENG-1', 'related')
    assert.deepEqual((await client.get('/issues/ENG-1')).body, before)
    assert.deepEqual(await history(client, 'ENG-2'), [['related_added', 'ENG-1']])
  })

  test('either side can remove it', async () => {
    const { client } = await setUp(2)
    await relate(client, 'ENG-1', 'ENG-2', 'blocking')
    const { status, body } = await unrelate(client, 'ENG-2', 'ENG-1')
    assert.deepEqual([status, body.key, body.blockedBy], [200, 'ENG-2', []])
    assert.deepEqual(await relations(client, 'ENG-1'), [[], [], []])
    assert.deepEqual(await history(client, 'ENG-1'), [['blocking_added', 'ENG-2'], ['blocking_removed', 'ENG-2']])
    assert.deepEqual(await history(client, 'ENG-2'), [['blocked_by_added', 'ENG-1'], ['blocked_by_removed', 'ENG-1']])
  })

  test('ids work like keys, and what makes no sense is refused', async () => {
    const { client } = await setUp(2)
    const { id: first } = (await client.get('/issues/ENG-1')).body
    const { id: second } = (await client.get('/issues/ENG-2')).body
    assert.equal((await relate(client, first, second.toUpperCase(), 'blocking')).status, 200)
    assert.deepEqual(await relations(client, 'ENG-2'), [['ENG-1'], [], []])
    assert.equal((await relate(client, 'ENG-1', 'ENG-1', 'related')).status, 400)
    assert.equal((await relate(client, first, 'ENG-1', 'related')).status, 400)
    assert.equal((await relate(client, 'ENG-1', 'ENG-2', 'duplicate')).status, 400)
    assert.equal((await relate(client, 'ENG-1', 'ENG-9', 'related')).status, 404)
    assert.equal((await relate(client, 'ENG-9', 'ENG-1', 'related')).status, 404)
    assert.equal((await unrelate(client, 'ENG-1', 'ENG-9')).status, 404)
  })

  test('deleting an issue takes it off the others, whose history says who did it', async () => {
    const { client: owner } = await setUp(4)
    const { client: member } = await signUpInvited(owner, 'Max')
    await relate(owner, 'ENG-1', 'ENG-2', 'blocking')
    await relate(owner, 'ENG-1', 'ENG-3', 'blocked_by')
    await relate(owner, 'ENG-1', 'ENG-4', 'related')
    assert.equal((await member.delete('/issues/ENG-1')).status, 204)
    for (const [key, type] of [['ENG-2', 'blocked_by'], ['ENG-3', 'blocking'], ['ENG-4', 'related']]) {
      assert.deepEqual(await relations(owner, key), [[], [], []])
      assert.deepEqual(await history(owner, key), [[`${type}_added`, 'ENG-1'], [`${type}_removed`, 'ENG-1']])
      assert.equal((await owner.get(`/issues/${key}`)).body.activity.at(-1).actor.name, 'Max')
    }
  })

  test('deleting one waits its turn while a merged pull request closes it and those around it', async () => {
    /** Creates issues, and returns their keys in the order in which they are locked. */
    const create = async (count: number) => {
      const { client } = await setUp(count)
      const all = await Promise.all(Array.from({ length: count }, async (_, n) => (await client.get(`/issues/ENG-${n + 1}`)).body as Ref))
      return { client, sorted: all.sort((a, b) => (a.id < b.id ? -1 : 1)) }
    }
    /** Deletes an issue while others are locked one after the other, as `closeIssues` does. */
    const deleteDuring = async (client: Client, key: string, [first, ...rest]: Ref[]) => {
      const lock = (tx: Pick<typeof db, 'select'>, { id }: Ref) => tx.select({ id: issues.id }).from(issues).where(eq(issues.id, id)).for('no key update')
      const { answer } = await db.transaction(async (tx) => {
        await lock(tx, first)
        const answer = client.delete(`/issues/${key}`)
        const waiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        while (!(await db.execute<{}>(waiting)).rowCount) await setTimeout(5)
        for (const other of rest) await lock(tx, other)
        return { answer }
      })
      assert.equal((await answer).status, 204)
    }

    const pair = await create(2)
    await relate(pair.client, pair.sorted[0].key, pair.sorted[1].key, 'related')
    await deleteDuring(pair.client, pair.sorted[1].key, pair.sorted)

    const parent = await create(2)
    await parent.client.patch(`/issues/${parent.sorted[0].key}`, { parentKey: parent.sorted[1].key })
    await deleteDuring(parent.client, parent.sorted[1].key, parent.sorted)

    // Only its relations are closed. They are added from the last to the first, so that no order is right by chance.
    const around = await create(5)
    const [deleted, ...others] = around.sorted
    for (const other of others.toReversed()) await relate(around.client, deleted.key, other.key, 'blocking')
    await deleteDuring(around.client, deleted.key, others)
    for (const { key } of others) assert.deepEqual(await relations(around.client, key), [[], [], []])
  })

  test('an issue of another workspace is as good as none', async () => {
    const { client: alice } = await setUp(2)
    const { id } = (await alice.get('/issues/ENG-2')).body
    const { client: bob } = await setUp(1)
    for (const other of ['ENG-2', id]) {
      const refused = await relate(bob, 'ENG-1', other, 'related')
      assert.equal(refused.status, 404)
      assert.deepEqual(refused.body, (await relate(bob, 'ENG-1', 'ENG-99', 'related')).body)
      assert.equal((await relate(bob, other, 'ENG-1', 'related')).status, 404)
    }
    assert.deepEqual(await relations(alice, 'ENG-2'), [[], [], []])
  })

  test('requests at the same time, from both sides, leave one relation that both agree on', async () => {
    const { client } = await setUp(3)
    for (let round = 0; round < 5; round++) {
      const answers = await Promise.all([
        relate(client, 'ENG-1', 'ENG-2', 'blocking'),
        relate(client, 'ENG-2', 'ENG-1', 'blocking'),
        relate(client, 'ENG-2', 'ENG-1', 'related'),
        unrelate(client, 'ENG-1', 'ENG-2'),
        relate(client, 'ENG-3', 'ENG-1', 'blocking'),
      ])
      assert.deepEqual(answers.map(({ status }) => status), [200, 200, 200, 200, 200])
      const [blockedBy, blocking, related] = await relations(client, 'ENG-2')
      const first = await relations(client, 'ENG-1')
      assert.deepEqual([first[1], first[0].filter((key) => key !== 'ENG-3'), first[2]].map(({ length }) => length), [blockedBy, blocking, related].map(({ length }) => length))
      assert.ok(blockedBy.length + blocking.length + related.length <= 1)
    }
  })
})
