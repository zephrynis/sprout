/** The statuses of a workspace, and what changing them does to its issues. */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { eq, ne, sql } from 'drizzle-orm'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { issueStatuses, issues } = await import('../db/schema.ts')
const { changeStatus, requireStatus } = await import('../issue-changes.ts')

after(closeDatabase)

interface Status {
  id: string
  name: string
  category: string
}

describe('statuses', () => {
  let owner: Client
  let member: Client
  let teamId: string
  let workspaceId: string
  const list = async (client = owner) => (await client.get<Status[]>('/statuses')).body
  const names = async () => (await list()).map(({ name }) => name)
  const idOf = async (name: string) => (await list()).find((status) => status.name === name)!.id
  const add = async (name: string, category: string) => (await owner.post('/statuses', { name, category })).body as Status

  before(async () => {
    const signedUp = await signUpOwner()
    owner = signedUp.client
    workspaceId = signedUp.session.workspace.id
    member = (await signUpInvited(owner)).client
    teamId = (await createTeam(owner)).id
  })

  test('a new workspace starts with one of each category, in the order of work', async () => {
    assert.deepEqual(
      (await list(member)).map(({ name, category }) => [name, category]),
      [['Backlog', 'backlog'], ['Todo', 'todo'], ['In progress', 'in_progress'], ['Done', 'done']],
    )
  })

  test('only owners change them', async () => {
    const id = await idOf('Todo')
    assert.equal((await member.post('/statuses', { name: 'Mine', category: 'todo' })).status, 403)
    assert.equal((await member.patch(`/statuses/${id}`, { name: 'Mine' })).status, 403)
    assert.equal((await member.delete(`/statuses/${id}`)).status, 403)
  })

  test('are added at the end of their category, renamed and moved within it', async () => {
    const review = await owner.post('/statuses', { name: ' In review ', category: 'in_progress' })
    assert.equal(review.status, 201)
    assert.deepEqual(await names(), ['Backlog', 'Todo', 'In progress', 'In review', 'Done'])

    assert.equal((await owner.patch(`/statuses/${review.body.id}`, { position: 0, name: 'Review' })).status, 204)
    assert.deepEqual(await names(), ['Backlog', 'Todo', 'Review', 'In progress', 'Done'])
    await owner.patch(`/statuses/${review.body.id}`, { position: 1, name: 'In review' })
    assert.deepEqual(await names(), ['Backlog', 'Todo', 'In progress', 'In review', 'Done'])
  })

  test('have a name of their own', async () => {
    assert.equal((await owner.post('/statuses', { name: 'Todo', category: 'done' })).body.error.code, 'name_taken')
    assert.equal((await owner.patch(`/statuses/${await idOf('Done')}`, { name: 'Todo' })).body.error.code, 'name_taken')
    assert.equal((await owner.post('/statuses', { name: 'Odd', category: 'odd' })).status, 400)
  })

  test('an issue is moved by status, or by category', async () => {
    const created = await owner.post('/issues', { teamId, title: 'Moves', statusId: await idOf('In review') })
    assert.equal(created.status, 201)
    assert.deepEqual([created.body.status, created.body.statusName], ['in_progress', 'In review'])
    const patch = async (body: object) => (await owner.patch(`/issues/${created.body.key}`, body)).body

    assert.equal((await patch({ status: 'in_progress' })).statusName, 'In review')
    assert.equal((await patch({ statusId: await idOf('In progress') })).statusName, 'In progress')
    const done = await patch({ status: 'done' })
    assert.deepEqual([done.status, done.statusName], ['done', 'Done'])
    assert.deepEqual(
      done.activity.filter(({ type }: { type: string }) => type === 'status_changed').map(({ target }: { target: string }) => target),
      ['In progress', 'Done'],
    )
  })

  test('those of another workspace cannot be used or changed', async () => {
    const other = (await signUpOwner('Other', 'Other')).client
    const id = await idOf('Todo')
    assert.equal((await other.patch(`/statuses/${id}`, { name: 'Theirs' })).status, 404)
    assert.equal((await other.delete(`/statuses/${id}`)).status, 404)
    const team = await createTeam(other)
    assert.equal((await other.post('/issues', { teamId: team.id, title: 'x', statusId: id })).status, 400)
  })

  test('deleting one moves its issues to the first other one of the category', async () => {
    const shipped = await add('Shipped', 'done')
    const { key } = (await owner.post('/issues', { teamId, title: 'Shipped', statusId: shipped.id })).body
    assert.equal((await owner.delete(`/statuses/${shipped.id}`)).status, 204)
    const issue = (await owner.get(`/issues/${key}`)).body
    assert.deepEqual([issue.status, issue.statusName], ['done', 'Done'])
    assert.deepEqual([issue.activity.at(-1).type, issue.activity.at(-1).target], ['status_changed', 'Done'])

    const last = await owner.delete(`/statuses/${await idOf('Done')}`)
    assert.equal(last.body.error.code, 'last_status')
    assert.ok((await names()).includes('Done'))
  })

  test('two deleted at once still leave one', async () => {
    const other = await add('Later', 'backlog')
    const answers = await Promise.all([other.id, await idOf('Backlog')].map((id) => owner.delete(`/statuses/${id}`)))
    assert.deepEqual(answers.map(({ status }) => status).sort(), [204, 409])
  })

  /** Resolves once a request waits for something that this test has locked. */
  async function untilWaiting() {
    const waiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
    while (!(await db.execute<{}>(waiting)).rowCount) await setTimeout(5)
  }

  test('moving one to another category takes its issues along, without a word in their history', async () => {
    const { key } = (await owner.post('/issues', { teamId, title: 'Goes along', statusId: await idOf('In review') })).body
    const move = async (body: object) => (await owner.patch(`/statuses/${await idOf('In review')}`, body)).status
    const issue = async () => (await owner.get(`/issues/${key}`)).body

    assert.equal(await move({ category: 'done', position: 0 }), 204)
    assert.deepEqual((await names()).slice(-2), ['In review', 'Done'])
    assert.deepEqual([(await issue()).status, (await issue()).statusName, (await issue()).activity.length], ['done', 'In review', 1])
    assert.equal(await move({ category: 'in_progress' }), 204)
    assert.deepEqual((await names()).slice(-3), ['In progress', 'In review', 'Done'])
    assert.equal((await issue()).status, 'in_progress')

    const only = await owner.patch(`/statuses/${await idOf('Done')}`, { category: 'todo' })
    assert.equal(only.body.error.code, 'last_status')
  })

  test('one can be deleted while an agent moves an issue out of it', async () => {
    const next = await add('Next up', 'todo')
    const { id, key } = (await owner.post('/issues', { teamId, title: 'Taken', statusId: next.id })).body
    const deleting = await db.transaction(async (tx) => {
      const inProgress = await requireStatus(tx, workspaceId, { category: 'in_progress' })
      const [issue] = await tx.select().from(issues).where(eq(issues.id, id)).for('update')
      const answer = owner.delete(`/statuses/${next.id}`)
      await untilWaiting()
      await changeStatus(tx, issue, inProgress, { userId: issue.createdById! })
      return { answer }
    })
    assert.equal((await deleting.answer).status, 204)
    assert.equal((await owner.get(`/issues/${key}`)).body.statusName, 'In progress')
  })

  test('everything at once leaves every issue with a status of its category', async () => {
    const review = await idOf('In review')
    const keys = await Promise.all([1, 2, 3].map(async (n) => (await owner.post('/issues', { teamId, title: `Busy ${n}`, statusId: review })).body.key))
    for (let round = 0; round < 8; round++) {
      const extra = await add(`Extra ${round}`, 'in_progress')
      const answers = await Promise.all([
        ...keys.map((key, n) => owner.patch(`/issues/${key}`, n % 2 ? { statusId: review } : { status: round % 2 ? 'todo' : 'in_progress' })),
        owner.patch(`/issues/${keys[round % 3]}`, { statusId: extra.id }),
        owner.patch(`/statuses/${review}`, { category: round % 2 ? 'in_progress' : 'done', position: 0 }),
        owner.patch(`/statuses/${extra.id}`, { position: 0 }),
        owner.delete(`/statuses/${extra.id}`),
      ])
      assert.deepEqual(answers.filter(({ status }) => status >= 500), [])
    }
    const wrong = await db.select({ key: issues.key }).from(issues).innerJoin(issueStatuses, eq(issueStatuses.id, issues.statusId)).where(ne(issueStatuses.category, issues.status))
    assert.deepEqual(wrong, [])
  })

  test('what only knows categories, as the previous version does, gets the default status', async () => {
    const { key, id } = (await owner.post('/issues', { teamId, title: 'Old', statusId: await idOf('In review') })).body
    await db.update(issues).set({ status: 'done' }).where(eq(issues.id, id))
    assert.equal((await owner.get(`/issues/${key}`)).body.statusName, 'Done')
  })
})
