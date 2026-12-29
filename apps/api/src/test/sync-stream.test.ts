import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

const { app } = await import('../app.ts')
const { db, pool } = await import('../db/client.ts')
const { labels, sessions, syncHeads, workspaceMembers } = await import('../db/schema.ts')
const { stopStreams } = await import('../sync/hub.ts')

after(closeDatabase)

type Message = { event: string; data: any }

/** Opens a stream as a browser would. `next` waits for the next message that is not a ping, and null is the end. */
async function openStream(client: Client, viewer: string, { epoch, version }: { epoch: string; version: number }, schema = 3) {
  const response = await app.request(`/api/sync/stream?since=${version}&epoch=${epoch}&schema=${schema}&viewer=${viewer}`, { headers: { Cookie: client.cookie() } })
  assert.equal(response.status, 200)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  async function next(ms = 3000): Promise<Message | null> {
    for (;;) {
      const end = text.indexOf('\n\n')
      if (end >= 0) {
        const [event, data] = text.slice(0, end).split('\n')
        text = text.slice(end + 2)
        if (event !== 'event: ping') return { event: event.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) }
        continue
      }
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Nothing arrived.')), ms)))
      const { done, value } = await Promise.race([reader.read(), late]).finally(() => clearTimeout(timer))
      if (done) return null
      text += value
    }
  }
  return { response, next, close: () => reader.cancel() }
}

async function setUp() {
  const { client: owner, session } = await signUpOwner('Olga')
  const { client: member, session: memberSession } = await signUpInvited(owner, 'Max')
  const workspaceId = session.workspace.id as string
  const [asOwner, asMember] = [`${session.user.id}.${workspaceId}`, `${memberSession.user.id}.${workspaceId}`]
  const start = async (client: Client, viewer: string) => (await client.request('GET', '/sync/bootstrap', undefined, { 'X-Sprout-Viewer': viewer })).body
  return { owner, member, workspaceId, asOwner, asMember, start, memberId: memberSession.user.id as string }
}

describe('a stream', () => {
  test('first says what was missed, then what changes, each to whom it is for', async () => {
    const { owner, member, asOwner, asMember, start, memberId } = await setUp()
    const point = await start(owner, asOwner)
    const team = await createTeam(owner)
    const [forOwner, forMember] = [await openStream(owner, asOwner, point), await openStream(member, asMember, await start(member, asMember))]
    assert.deepEqual(['Content-Type', 'Cache-Control', 'X-Accel-Buffering'].map((name) => forOwner.response.headers.get(name)), ['text/event-stream', 'no-cache, no-transform', 'no'])
    const missed = await forOwner.next()
    assert.deepEqual([missed?.event, missed?.data.from, missed?.data.rows.team[0].key], ['change', point.version, 'ENG'])
    assert.deepEqual((await forMember.next())?.data.rows, {})

    const created = await owner.post('/issues', { teamId: team.id, title: 'For you', assigneeId: memberId })
    const [told, toldMember] = [await forOwner.next(), await forMember.next()]
    assert.deepEqual([told?.data.from, told?.data.to], [missed?.data.to, Number(created.headers.get('X-Sync-Version'))])
    assert.deepEqual([told?.data.rows.issue[0].id, told?.data.rows.notification], [created.body.id, undefined])
    assert.equal(toldMember?.data.rows.notification[0].issueId, created.body.id)
    await Promise.all([forOwner.close(), forMember.close()])
  })

  test('misses nothing while others write, and says so in one unbroken line', async () => {
    const { owner, asOwner, start, workspaceId } = await setUp()
    const point = await start(owner, asOwner)
    const writing = (async () => {
      for (let round = 0; round < 40; round++) await Promise.all([0, 1, 2].map((one) => db.insert(labels).values({ workspaceId, name: `${round}-${one}` })))
    })()
    const streams = []
    for (let index = 0; index < 6; index++) {
      streams.push(await openStream(owner, asOwner, point))
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await writing
    const [{ version }] = await db.select().from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId))
    await Promise.all(
      streams.map(async ({ next, close }) => {
        const names = new Set<string>()
        let at = point.version
        while (at < version) {
          const message = await next()
          assert.equal(message?.event, 'change')
          assert.equal(message?.data.from, at)
          at = message?.data.to
          for (const { name } of message?.data.rows.label ?? []) names.add(name)
        }
        assert.equal(names.size, 120)
        await close()
      }),
    )
  })

  test('ends for whoever left, signed out or went to another workspace, and for nobody else', async () => {
    const { owner, member, workspaceId, asOwner, asMember, start, memberId } = await setUp()
    const point = await start(owner, asOwner)
    const change = () => db.insert(labels).values({ workspaceId, name: randomUUID() })
    const stays = await openStream(owner, asOwner, point)

    const guest = await signUpInvited(owner, 'Guest')
    const guestId = guest.session.user.id as string
    const switching = await signUpOwner('Two')
    const link = (await owner.post('/invites')).body.token
    await switching.client.post('/invites/accept', { token: link })
    const cases: [string, Client, string, () => Promise<unknown>][] = [
      ['left', member, asMember, () => owner.delete(`/members/${memberId}`)],
      ['signed_out', guest.client, `${guestId}.${workspaceId}`, () => db.delete(sessions).where(eq(sessions.userId, guestId))],
      ['viewer_changed', switching.client, `${switching.session.user.id}.${workspaceId}`, () => switching.client.post('/workspaces/switch', { workspaceId: switching.session.workspace.id })],
    ]
    for (const [reason, client, viewer, act] of cases) {
      const { next } = await openStream(client, viewer, await start(client, viewer))
      assert.equal((await next())?.event, 'change')
      await act()
      await change()
      let message = await next()
      while (message?.event === 'change') message = await next()
      assert.deepEqual(message, { event: 'gone', data: { reason } })
      assert.equal(await next(), null)
    }

    const [{ version }] = await db.select().from(syncHeads).where(eq(syncHeads.workspaceId, workspaceId))
    let at = 0
    while (at < version) {
      const message = await stays.next()
      assert.equal(message?.event, 'change')
      at = message?.data.to
    }
    await stays.close()
  })

  test('sends whoever may see something else from now on to begin anew', async () => {
    const { owner, member, asOwner, asMember, start, memberId } = await setUp()
    const [forOwner, forMember] = [await openStream(owner, asOwner, await start(owner, asOwner)), await openStream(member, asMember, await start(member, asMember))]
    await Promise.all([forOwner.next(), forMember.next()])
    await db.update(workspaceMembers).set({ role: 'owner' }).where(eq(workspaceMembers.userId, memberId))
    assert.deepEqual((await forOwner.next())?.data.rows.member.map(({ id, role }: any) => [id, role]), [[memberId, 'owner']])
    assert.deepEqual(await forMember.next(), { event: 'reset', data: { reset: true, schema: 3 } })
    assert.equal(await forMember.next(), null)
    const again = await openStream(member, asMember, await start(member, asMember))
    assert.equal((await again.next())?.event, 'change')
    await Promise.all([forOwner.close(), again.close()])
  })

  test('sends whoever it cannot tell to begin anew', async () => {
    const { owner, asOwner, start, workspaceId } = await setUp()
    const point = await start(owner, asOwner)
    for (const [from, schema] of [[{ ...point, epoch: randomUUID() }, 3], [{ ...point, version: point.version + 9 }, 3], [point, 4]] as const) {
      const { next } = await openStream(owner, asOwner, from, schema)
      assert.deepEqual(await next(), { event: 'reset', data: { reset: true, schema: 3 } })
      assert.equal(await next(), null)
    }
    // A backup is restored while it is open.
    const open = await openStream(owner, asOwner, point)
    await open.next()
    await db.update(syncHeads).set({ epoch: randomUUID() }).where(eq(syncHeads.workspaceId, workspaceId))
    await db.insert(labels).values({ workspaceId, name: 'After' })
    assert.equal((await open.next())?.event, 'reset')
  })

  test('goes on after the connection to Postgres was lost', async () => {
    const { owner, asOwner, start, workspaceId } = await setUp()
    const { next, close } = await openStream(owner, asOwner, await start(owner, asOwner))
    await next()
    await pool.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query = 'listen sprout_sync'`)
    await db.insert(labels).values({ workspaceId, name: 'Meanwhile' })
    assert.equal((await next(5000))?.data.rows.label[0].name, 'Meanwhile')
    await close()
  })

  test('is refused to someone who has very many', async () => {
    const { owner, asOwner, start } = await setUp()
    const point = await start(owner, asOwner)
    const streams = await Promise.all(Array.from({ length: 30 }, () => openStream(owner, asOwner, point)))
    await Promise.all(streams.map(({ next }) => next()))
    const { status, body } = await owner.get(`/sync/stream?since=0&epoch=${point.epoch}&schema=3&viewer=${asOwner}`)
    assert.deepEqual([status, body.error.code], [429, 'rate_limited'])
    await Promise.all(streams.map(({ close }) => close()))
    const again = await openStream(owner, asOwner, point)
    assert.equal((await again.next())?.event, 'change')
    await again.close()
  })
})

// Last, because nothing opens a stream in this process after that.
test('stopping ends every stream, also those that are still catching up', async () => {
  const { owner, asOwner, start } = await setUp()
  const point = await start(owner, asOwner)
  const open = await openStream(owner, asOwner, point)
  await open.next()
  const catchingUp = await openStream(owner, asOwner, point)
  await stopStreams()
  assert.equal(await open.next(), null)
  assert.equal(await catchingUp.next(), null)
  assert.equal((await owner.get(`/sync/stream?since=0&epoch=${point.epoch}&schema=3&viewer=${asOwner}`)).status, 503)
})
