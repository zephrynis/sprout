/** Issues that move to Done because a pull request that closes them was merged, on every kind of host. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { eq, inArray, sql } from 'drizzle-orm'
import { type Client, closeDatabase, createClient, createTeam, signUpOwner } from './helpers.ts'
import { type StandInPull, newPullState, pull } from './pull-request-host.ts'
import { type Setup, ada, addMember, ben, connectAccount, pullRow, setUp, sync } from './pull-request-setup.ts'

const { db } = await import('../db/client.ts')
const { issues, pullRequests } = await import('../db/schema.ts')
const { loadRepository, syncPullRequest } = await import('../pulls/sync.ts')

let admin: Client
before(async () => {
  admin = (await signUpOwner('Admin')).client
  await admin.patch('/admin/settings', { allowPublicProjects: true })
})
after(closeDatabase)

for (const kind of ['github', 'gitlab', 'forgejo'] as const) {
  describe(`closing issues from ${kind}`, () => {
    let setup: Setup
    let owner: Client
    let teamId: string
    let key: string

    before(async () => {
      setup = await setUp(kind, admin)
      owner = setup.owner
      await connectAccount(setup, (await addMember(setup, 'Ada')).client, ada)
      teamId = (await createTeam(owner, 'Engineering', 'ENG')).id
      await sync(setup)
    })
    after(() => setup.host.stop())
    beforeEach(async () => {
      Object.assign(setup.host.state, newPullState())
      await db.delete(pullRequests).where(eq(pullRequests.repositoryId, setup.repositoryId))
      await owner.patch(`/teams/${teamId}`, { closeOnMerge: true })
      key = (await owner.post('/issues', { teamId, title: 'Greet people' })).body.key
    })

    const now = () => new Date().toISOString()
    const open = async (number: number, body: string, given: Partial<StandInPull> = {}) => {
      const one = pull({ repoId: 1, number, author: ada, body, created: now(), updated: now(), ...given })
      setup.host.state.pulls.push(one)
      await sync(setup)
      return one
    }
    const change = async (one: StandInPull, changes: Partial<StandInPull>) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      Object.assign(one, changes, { updated: now() })
      await sync(setup)
    }
    const merged = { state: 'closed', merged: true, endedBy: ada } as const
    const issue = async (which = key) => (await owner.get(`/issues/${which}`)).body
    const status = async (which = key) => (await issue(which)).status
    /** Which issues its page says merging it moves. */
    const closing = async (number: number) =>
      (await owner.get(`/pull-requests/${(await pullRow(setup, number)).id}`)).body.issues.filter((one: any) => one.closes).map((one: any) => one.key)

    test('merging it moves the issue to Done, in the name of whoever merged it', async () => {
      const other = (await owner.post('/issues', { teamId, title: 'Only mentioned' })).body.key
      const one = await open(1, `Closes ${key}. See ${other}.`)
      assert.equal(await status(), 'todo')
      assert.deepEqual(await closing(1), [key])
      await change(one, merged)
      assert.equal(await status(other), 'todo')
      const { status: now, activity } = await issue()
      assert.equal(now, 'done')
      const { type, target, actor, mergedPullRequest } = activity.at(-1)
      assert.deepEqual([type, target, actor.name, mergedPullRequest], ['status_changed', 'Done', 'Ada', { id: (await pullRow(setup, 1)).id, number: 1 }])
      const [told] = (await owner.get('/notifications')).body
      assert.deepEqual([told.type, told.issue.key, told.actor.name], ['status', key, 'Ada'])

      // Moved back, it stays there.
      await owner.patch(`/issues/${key}`, { status: 'todo' })
      await syncPullRequest((await loadRepository(setup.repositoryId))!, 1)
      assert.equal(await status(), 'todo')
    })

    test('someone Sprout does not know is not named', async () => {
      const project = (await owner.post('/projects', { name: `Open ${kind}` })).body
      await owner.request('PUT', `/projects/${project.id}/public`, { isPublic: true })
      await owner.patch(`/issues/${key}`, { projectId: project.id, confirmPublic: true })
      await change(await open(1, `Fixes ${key}`), { ...merged, endedBy: ben })
      const entry = (await issue()).activity.at(-1)
      assert.deepEqual([entry.target, entry.actor, entry.mergedPullRequest.number], ['Done', null, 1])
      const shown = (await createClient().get(`/public/projects/${project.id}/issues/${key}`)).body.issue.activity.at(-1)
      assert.deepEqual([shown.target, shown.actor], ['Done', null])
      assert.equal('mergedPullRequest' in shown, false)
    })

    test('it gets the first of the statuses for finished work', async () => {
      const shipped = (await owner.post('/statuses', { name: 'Shipped', category: 'done' })).body
      await owner.patch(`/statuses/${shipped.id}`, { position: 0 })
      await change(await open(1, `Closes ${key}`), merged)
      const { statusName, activity } = await issue()
      assert.deepEqual([statusName, activity.at(-1).target], ['Shipped', 'Shipped'])
      await owner.delete(`/statuses/${shipped.id}`)
    })

    test('nothing moves without the setting, on closing, on another branch, or once unlinked', async () => {
      await change(await open(1, `Closes ${key}`), { state: 'closed', endedBy: ada })
      const two = await open(2, `Closes ${key}`, { target: 'release' })
      assert.deepEqual(await closing(2), [])
      await change(two, merged)
      const three = await open(3, `Closes ${key}`)
      await owner.delete(`/pull-requests/${(await pullRow(setup, 3)).id}/issues/${key}`)
      await change(three, merged)
      await change(await open(4, `Closes ${key}`), { ...merged, body: `About ${key}` })
      await owner.patch(`/teams/${teamId}`, { closeOnMerge: false })
      const five = await open(5, `Closes ${key}`)
      assert.deepEqual(await closing(5), [])
      await change(five, merged)
      assert.equal(await status(), 'todo')
    })

    test('what was merged before the repository was shown moves nothing', async () => {
      const old = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      setup.host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada, body: `Closes ${key}`, created: old, updated: old, ...merged }))
      await syncPullRequest((await loadRepository(setup.repositoryId))!, 1)
      assert.equal((await pullRow(setup, 1)).state, 'merged')
      assert.equal(await status(), 'todo')
    })

    test('with several, the last one to be merged moves it', async () => {
      const one = await open(1, `Closes ${key}`)
      const two = await open(2, `Part of ${key}`)
      await change(two, { body: `Resolves ${key}`, draft: kind !== 'forgejo' })
      assert.deepEqual([await closing(1), await closing(2)], [[], []])
      await change(one, merged)
      assert.equal(await status(), 'todo')
      assert.deepEqual(await closing(2), [key])
      await change(two, merged)
      assert.equal(await status(), 'done')
    })

    if (kind === 'github') {
      test('reading pull requests waits its turn while the issues they mention are locked in order', async () => {
        const keys = [key]
        while (keys.length < 8) keys.push((await owner.post('/issues', { teamId, title: 'Another' })).body.key)
        const sorted = await db.select({ id: issues.id, key: issues.key }).from(issues).where(inArray(issues.key, keys)).orderBy(issues.id)
        /** Locks them one after the other while something is read. */
        const during = async (read: () => Promise<unknown>) => {
          const { reading } = await db.transaction(async (tx) => {
            // As when an issue is deleted along with its relations.
            const lock = (id: string) => tx.select({ id: issues.id }).from(issues).where(eq(issues.id, id)).for('update')
            await lock(sorted[0].id)
            const reading = read()
            const waiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
            while (!(await db.execute<{}>(waiting)).rowCount) await new Promise((resolve) => setTimeout(resolve, 5))
            for (const { id } of sorted.slice(1)) await lock(id)
            return { reading }
          })
          await reading
        }
        const repository = (await loadRepository(setup.repositoryId))!
        const add = (number: number, given: Partial<StandInPull>) =>
          setup.host.state.pulls.push(pull({ repoId: 1, number, author: ada, created: now(), updated: now(), ...given }))

        // Merged before it was ever read, so it links and closes them in one go.
        add(1, { body: `Closes ${keys.join(', ')}`, ...merged })
        await during(() => syncPullRequest(repository, 1))
        for (const one of keys) assert.equal(await status(one), 'done')

        // Several that are new to the list, each about another issue.
        sorted.forEach((one, n) => add(n + 2, { title: `About ${one.key}` }))
        setup.host.state.pulls.reverse()
        await during(() => sync(setup))
        assert.equal((await owner.get(`/issues/${sorted[7].key}`)).body.pullRequests.length, 2)
      })

      test('one higher up in a stack goes into the branch of the stack', async () => {
        setup.host.state.stacks = [{ number: 1, base: 'main', pulls: [1, 2] }]
        await open(1, '')
        const two = await open(2, `Closes ${key}`, { target: 'branch-1' })
        assert.deepEqual(await closing(2), [key])
        await change(two, merged)
        assert.equal(await status(), 'done')
      })
    }

    test('two that are merged at the same time move it once', async () => {
      const both = [await open(1, `Closes ${key}`), await open(2, `Closes ${key}`)]
      await new Promise((resolve) => setTimeout(resolve, 5))
      for (const one of both) Object.assign(one, merged, { updated: now() })
      const repository = (await loadRepository(setup.repositoryId))!
      await Promise.all([1, 2].map((number) => syncPullRequest(repository, number)))
      const { status: after, activity } = await issue()
      assert.equal(after, 'done')
      assert.equal(activity.filter(({ type }: { type: string }) => type === 'status_changed').length, 1)
    })
  })
}
