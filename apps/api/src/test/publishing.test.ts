/** What the API lets an agent publish, the token it is pushed with, and the draft pull requests afterwards. */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
// Both sides must agree on what a push looks like, so this is the runner's own check of it.
import { allowedPushSchema } from '../../../runner/src/input.ts'
import { GitWorld, token as gitToken } from '../../../runner/src/test/git-world.ts'
import type { AllowedPush, PublishRequest, PublishSteps, PushResult, RunBranch, RunFacts } from '../agents/publishing.ts'
import type { Auth } from '../auth.ts'
import { closeDatabase, signUpOwner } from './helpers.ts'
import { client as app, hostPull, personToken, startPublishingHost } from './publishing-host.ts'

const { withPushToken } = await import('../agents/push-token.ts')
const { provenHosts } = await import('../agents/provider-trial.ts')
const { committerEmail, decidePush, findFrozen, publish, settlePush } = await import('../agents/publishing.ts')
const { actAs } = await import('../connections/actor.ts')
const { loadConnection, sealConnection, sealIntegration } = await import('../connections/credentials.ts')
const { githubPublishing: host } = await import('../connections/providers/github-publishing.ts')
const { db } = await import('../db/client.ts')
const { connections, integrations } = await import('../db/schema.ts')

const repo = { hostId: '1', name: 'acme/website' }
const prefix = 'sprout/spr-57-k3f9'
const [one, two, three] = [`${prefix}/1-schema`, `${prefix}/2-api`, `${prefix}/3-page`]
const sha = (letter: string) => letter.repeat(40)

let github: Awaited<ReturnType<typeof startPublishingHost>>
let auth: Auth
const integrationId = randomUUID()
const connectionId = randomUUID()

before(async () => {
  process.env.SPROUT_SECRET_KEY ??= randomBytes(32).toString('base64')
  github = await startPublishingHost()
  const { session } = await signUpOwner('Ada')
  auth = { user: session.user, sessionId: 'a-session', role: 'owner' } as Auth
  await db.insert(integrations).values({
    ...{ id: integrationId, provider: 'github', name: 'GitHub', baseUrl: github.baseUrl, allowPrivateNetwork: true },
    ...{ config: { clientId: app.id }, secrets: sealIntegration(integrationId, { clientSecret: app.secret }) },
  })
  await db.insert(connections).values({
    ...{ id: connectionId, integrationId, ownerType: 'personal', userId: session.user.id, method: 'oauth', name: 'ada' },
    ...{ accountId: '11', accountName: 'ada', secrets: sealConnection(connectionId, { accessToken: personToken }) },
  })
})
after(async () => {
  github.stop()
  await closeDatabase()
})
beforeEach(() => void github.reset())

const ask = (...branches: (Partial<PublishRequest['branches'][number]> & { name: string; commit: string })[]): PublishRequest => ({
  repository: 'acme/website',
  branches: branches.map((branch) => ({ title: 'A title', description: 'What changed.', ...branch })),
})
const factsWith = (given: Partial<RunFacts> = {}): RunFacts => ({
  ...{ isActive: true, isPermitted: true, hasUnclearPush: false, isRepositoryAllowed: true, repository: 'acme/website', prefix, startingBranch: 'main' },
  ...{ startingCommit: sha('a'), openedPrivate: false, allowPrivateToPublic: false, allowWorkflowChanges: false },
  ...{ committerEmail: '11+ada@users.noreply.github.com', branches: [] },
  ...given,
})
const branch = (name: string, commit: string, given: Partial<RunBranch> = {}): RunBranch => ({
  name, commit, below: null, changedByOthers: false, pullNumber: null, pullAttempt: null, ...given,
})
/** As the starter. Until `actForRun` exists, only someone at their browser can be one. */
const asAda = <T>(use: Parameters<typeof actAs<T>>[3]) => actAs(auth, { id: integrationId, name: 'GitHub' }, randomUUID(), use)
const decide = (facts: RunFacts, request: PublishRequest) => asAda((actor) => decidePush(host, actor, repo, facts, request))

/** Puts the run's branches on the code host too. */
function there(...branches: RunBranch[]) {
  for (const { name, commit } of branches) github.state.branches.set(name, commit)
  return branches
}

/** A run whose records are kept in memory, and a push that moves the stand-in's branches. */
function run(given: Partial<RunFacts> = {}, push?: (allowed: AllowedPush) => Promise<PushResult>, proven: readonly string[] | undefined = [github.baseUrl]) {
  const facts = factsWith(given)
  const log: string[] = []
  const pushes: AllowedPush[] = []
  const move = (allowed: AllowedPush): PushResult => {
    for (const { name, commit } of allowed.branches) github.state.branches.set(name, commit)
    return { result: 'pushed', branches: allowed.branches.map(({ name, commit, expected }) => ({ name, before: expected, after: commit, rewritten: false })) }
  }
  const steps: Omit<PublishSteps, 'actor'> = {
    host,
    repo,
    proven,
    facts: async () => structuredClone(facts),
    withToken: async (workflows, use) => withPushToken((await loadConnection(connectionId))!, repo, { workflows }, use, proven),
    async push(allowed) {
      pushes.push(allowed)
      assert.ok(github.state.narrowTokens.has(allowed.token), 'pushes with a narrow token that still works')
      return push ? push(allowed) : move(allowed)
    },
    async started() {
      log.push('started')
      facts.hasUnclearPush = true
    },
    async pushed(branches, layers) {
      log.push('pushed')
      facts.hasUnclearPush = false
      for (const { name, after } of branches) {
        const known = facts.branches.find((row) => row.name === name)
        if (known) Object.assign(known, { commit: after, below: layers.get(name) ?? null })
        else facts.branches.push(branch(name, after, { below: layers.get(name) ?? null }))
      }
    },
    async refused(reason, changed, endsPush) {
      log.push(`refused ${changed.join()}: ${reason}`)
      if (endsPush) facts.hasUnclearPush = false
    },
    unclear: async () => void log.push('unclear'),
    async pullStarting(name, attempt) {
      assert.ok(!github.writes().some(({ body }) => body.head === name), 'saved before the draft is asked for')
      facts.branches.find((row) => row.name === name)!.pullAttempt = attempt
    },
    async pullOpened(name, number) {
      log.push(`opened ${number}`)
      facts.branches.find((row) => row.name === name)!.pullNumber = number
    },
  }
  return { facts, log, pushes, move, publish: (request: PublishRequest) => asAda((actor) => publish({ ...steps, actor }, request)) }
}

describe('what may be pushed', () => {
  test('names exactly what the runner may do, in its own terms', async () => {
    const branches = there(branch(one, sha('b')), branch(two, sha('c'), { below: one, changedByOthers: true }))
    const allowed = await decide(factsWith({ branches }), ask({ name: one, commit: sha('d') }, { name: two, commit: sha('e') }, { name: three, commit: sha('f') }))
    assert.deepEqual(allowed.branches, [
      { name: one, commit: sha('d'), expected: sha('b'), mayRewrite: true, above: [{ name: two, commit: sha('c'), base: sha('b') }] },
      { name: two, commit: sha('e'), expected: sha('c'), mayRewrite: false, above: [] },
      { name: three, commit: sha('f'), expected: null, mayRewrite: true, above: [] },
    ])
    assert.equal(allowed.url, `${github.baseUrl}/acme/website.git`)
    const checked = allowedPushSchema.safeParse({ ...allowed, url: 'https://github.com/acme/website.git', token: 'x' })
    assert.ok(checked.success, String(checked.error))
    assert.deepEqual(github.writes(), [])
  })

  test('protects a layer from a new one that goes under it', async () => {
    const branches = there(branch(one, sha('b')), branch(three, sha('c'), { below: one }), branch(`${prefix}/4`, sha('d'), { below: three }))
    const upper = [{ name: three, commit: sha('c'), base: sha('b') }, { name: `${prefix}/4`, commit: sha('d'), base: sha('c') }]
    const between = await decide(factsWith({ branches }), ask({ name: one, commit: sha('b') }, { name: two, commit: sha('e') }, { name: three, commit: sha('c') }))
    assert.deepEqual(between.branches.map(({ above }) => above), [upper, upper, upper.slice(1)])
    // Under the lowest one, which was on the starting branch.
    const lowest = await decide(factsWith({ branches }), ask({ name: two, commit: sha('e') }, { name: one, commit: sha('b') }))
    assert.deepEqual(lowest.branches[0].above, [{ name: one, commit: sha('b'), base: null }, ...upper])
  })

  test('refuses a run that ended, lost its permission or may not use the repository', async () => {
    const request = ask({ name: one, commit: sha('b') })
    await assert.rejects(decide(factsWith({ isActive: false }), request), /has ended/)
    await assert.rejects(decide(factsWith({ isPermitted: false }), request), /no longer let agents work/)
    await assert.rejects(decide(factsWith({ hasUnclearPush: true }), request), /A person has to look/)
    await assert.rejects(decide(factsWith({ isRepositoryAllowed: false }), request), /cannot publish to/)
    await assert.rejects(decide(factsWith(), { ...request, repository: 'acme/other' }), /cannot publish to/)
    assert.deepEqual(github.state.requests, [])
  })

  test('refuses other branches, and a stack that is upside down', async () => {
    for (const name of ['main', prefix, 'sprout/spr-57-k3f99/1', 'sprout/spr-58-aaaa/1']) {
      await assert.rejects(decide(factsWith(), ask({ name, commit: sha('b') })), /not one of this run's branches/)
    }
    const branches = there(branch(one, sha('b')), branch(two, sha('c'), { below: one }))
    await assert.rejects(decide(factsWith({ branches }), ask({ name: two, commit: sha('d') }, { name: one, commit: sha('e') })), /from the bottom to the top/)
  })

  test('refuses a repository that can only be read, or that another one replaced', async () => {
    const request = ask({ name: one, commit: sha('b') })
    github.state.repo.push = false
    await assert.rejects(decide(factsWith(), request), /cannot change/)
    Object.assign(github.state.repo, { push: true, archived: true })
    await assert.rejects(decide(factsWith(), request), /cannot change/)
    Object.assign(github.state.repo, { archived: false, id: 2 })
    await assert.rejects(decide(factsWith(), request), /404/)
  })

  test('refuses a branch that someone else made or moved', async () => {
    github.state.branches.set(one, sha('b'))
    await assert.rejects(decide(factsWith(), ask({ name: one, commit: sha('c') })), /did not create it/)
    // Also where it is the very commit that is asked for.
    await assert.rejects(decide(factsWith(), ask({ name: one, commit: sha('b') })), /did not create it/)
    const facts = factsWith({ branches: [branch(one, sha('d'))] })
    const moved = { message: /Sync first/, changed: [one] }
    await assert.rejects(decide(facts, ask({ name: one, commit: sha('c') })), moved)
    github.state.branches.delete(one)
    await assert.rejects(decide(facts, ask({ name: one, commit: sha('c') })), moved)
  })

  test('refuses to publish to a public repository after opening a private one', async () => {
    const request = ask({ name: one, commit: sha('b') })
    Object.assign(github.state.repo, { private: false, visibility: 'public' })
    await assert.rejects(decide(factsWith({ openedPrivate: true }), request), /is public/)
    await decide(factsWith(), request)
    await decide(factsWith({ openedPrivate: true, allowPrivateToPublic: true }), request)
    Object.assign(github.state.repo, { private: true, visibility: 'internal' })
    await decide(factsWith({ openedPrivate: true }), request)
  })
})

describe('frozen pull requests', () => {
  const frozen = () => asAda((actor) => findFrozen(host, actor, repo, one)).then((pull) => pull?.number ?? null)

  test('stop a branch when they are ready, set to merge or queued', async () => {
    github.state.pulls = [hostPull({ number: 1, head: one })]
    assert.equal(await frozen(), null)
    for (const change of [{ draft: false }, { autoMerge: true }, { queued: true }]) {
      github.state.pulls = [hostPull({ number: 1, head: one, ...change })]
      assert.equal(await frozen(), 1, JSON.stringify(change))
      const facts = factsWith({ branches: there(branch(one, sha('b'), { pullNumber: 1 })) })
      await assert.rejects(decide(facts, ask({ name: one, commit: sha('c') })), /A person has to make it a draft again/)
    }
    for (const state of ['MERGED', 'CLOSED'] as const) {
      github.state.pulls = [hostPull({ number: 1, head: one, draft: false, state })]
      assert.equal(await frozen(), null)
    }
  })

  test('stop the branches below them, whoever opened them', async () => {
    github.state.pulls = [
      hostPull({ number: 1, head: one }),
      hostPull({ number: 2, head: two, base: one }),
      hostPull({ number: 3, head: 'by-hand', base: two, draft: false, author: 12 }),
    ]
    assert.equal(await frozen(), 3)
    // A second one from the same branch.
    github.state.pulls = [hostPull({ number: 1, head: one }), hostPull({ number: 2, head: one, base: 'release', draft: false, author: 12 })]
    assert.equal(await frozen(), 2)
  })

  test('do not count when they are from the same name in a fork, and going round in circles ends', async () => {
    github.state.pulls = [hostPull({ number: 1, head: one, headRepo: 77, draft: false })]
    assert.equal(await frozen(), null)
    github.state.pulls = [hostPull({ number: 1, head: one, base: two }), hostPull({ number: 2, head: two, base: one })]
    assert.equal(await frozen(), null)
  })

  test('could be in another repository, so one with forks is refused, or where that is not known', async () => {
    const facts = factsWith({ branches: there(branch(one, sha('b'))) })
    const changes: Partial<typeof github.state.repo>[] = [{ fork: true }, { forks_count: 1 }, { fork: undefined }, { forks_count: undefined }]
    for (const change of changes) {
      github.reset()
      there(branch(one, sha('b')))
      Object.assign(github.state.repo, change)
      await assert.rejects(frozen(), /is a fork or has forks/, JSON.stringify(change))
      // For a new branch too, or the agent could publish once and then never again.
      for (const name of [one, two]) await assert.rejects(decide(facts, ask({ name, commit: sha('c') })), /is a fork or has forks/)
    }
  })

  test('are never overlooked in a list that is too long', async () => {
    github.state.pulls = Array.from({ length: 101 }, (_, i) => hostPull({ number: i + 1, head: one }))
    await assert.rejects(frozen(), /too many pull requests/)
  })

  test('do not stop an upper layer while the one below only waits', async () => {
    const branches = there(branch(one, sha('b'), { pullNumber: 1 }), branch(two, sha('c'), { below: one, pullNumber: 2 }))
    github.state.pulls = [hostPull({ number: 1, head: one, draft: false }), hostPull({ number: 2, head: two, base: one })]
    await decide(factsWith({ branches }), ask({ name: one, commit: sha('b') }, { name: two, commit: sha('d') }))
    await assert.rejects(decide(factsWith({ branches }), ask({ name: one, commit: sha('e') }, { name: two, commit: sha('d') })), /#1 is no longer a draft/)
  })
})

describe('the token for a push', () => {
  const narrow = async (workflows = false, use = async (token: string) => token) => withPushToken((await loadConnection(connectionId))!, repo, { workflows }, use, [github.baseUrl])

  test('can push to one repository, and is cancelled afterwards', async () => {
    let seen = ''
    await narrow(false, async (token) => {
      assert.ok(github.state.narrowTokens.has(token))
      return (seen = token)
    })
    assert.notEqual(seen, personToken)
    assert.deepEqual(github.state.cancelled, [seen])
    const { body } = github.state.requests.find(({ path }) => path.endsWith('/scoped'))!
    assert.deepEqual(body, { access_token: personToken, target: 'acme', repository_ids: [1], permissions: { contents: 'write' } })
    await narrow(true)
    assert.deepEqual(github.state.requests.findLast(({ path }) => path.endsWith('/scoped'))!.body.permissions, { contents: 'write', workflows: 'write' })
  })

  test('is cancelled when the push fails too, and failing to cancel it hides nothing', async () => {
    await assert.rejects(narrow(false, async () => Promise.reject(new Error('push failed'))), /push failed/)
    assert.equal(github.state.cancelled.length, 1)
    github.state.cancelFails = true
    assert.ok(await narrow())
  })

  test('is not used if it could do anything else', async () => {
    const answers: (typeof github.state.scoped)[] = [
      { permissions: { metadata: 'read', contents: 'write', pull_requests: 'write' } },
      { permissions: { metadata: 'read', contents: 'write', workflows: 'write' } },
      { permissions: { metadata: 'read', contents: 'admin' } },
      { permissions: { metadata: 'read', contents: 'read' } },
      { permissions: {} },
      { selection: 'all' },
      { repositories: [1, 2] },
      { repositories: [2] },
      { repositories: [] },
    ]
    for (const scoped of answers) {
      github.reset()
      github.state.scoped = scoped
      await assert.rejects(narrow(false, async () => assert.fail('used')), /GitHub made a token/, JSON.stringify(scoped))
      assert.equal(github.state.cancelled.length, 1, JSON.stringify(scoped))
    }
  })

  test('is never the whole one instead', async () => {
    for (const scoped of [{ status: 404 }, { status: 422 }, { status: 500 }, { token: personToken }]) {
      github.reset()
      github.state.scoped = scoped
      const { publish: go, pushes, log } = run()
      const { answer } = await go(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, false)
      assert.ok(!answer.message.includes(personToken) && !answer.message.includes(app.secret))
      assert.deepEqual(pushes, [])
      assert.match(log.join(), /^refused/)
      assert.ok(!github.state.cancelled.includes(personToken))
    }
  })

  test('needs a sign-in through the app, to act with', async () => {
    const loaded = (await loadConnection(connectionId))!
    const other = (given: object) => withPushToken({ ...loaded, connection: { ...loaded.connection, ...given } }, repo, { workflows: false }, async () => assert.fail('used'), [github.baseUrl])
    await assert.rejects(other({ method: 'token' }), /signed in/)
    await assert.rejects(other({ ownerType: 'workspace' }), /signed in/)
    await assert.rejects(other({ config: { access: 'identify' } }), /signed in/)
    assert.deepEqual(github.state.requests, [])
  })
})

describe('publishing', () => {
  test('opens linked drafts from the bottom up, and updates them the next time', async () => {
    const { publish: go, facts, log } = run()
    const first = await go(ask({ name: one, commit: sha('b'), title: ' Add\n the schema ' }, { name: two, commit: sha('c') }))
    assert.equal(first.answer.ok, true, first.answer.message)
    assert.deepEqual(github.state.pulls.map(({ head, base, draft, title }) => ({ head, base, draft, title })), [
      { head: one, base: 'main', draft: true, title: 'Add the schema' },
      { head: two, base: one, draft: true, title: 'A title' },
    ])
    assert.match(github.state.pulls[0].body, /^What changed\.[^]+Made by an agent in Sprout/)
    assert.deepEqual(log, ['started', 'pushed', 'opened 1', 'opened 2'])
    assert.equal(facts.branches[1].below, one)

    const again = await go(ask({ name: one, commit: sha('d'), title: 'Add the schema' }, { name: two, commit: sha('e'), description: 'More.' }))
    assert.deepEqual(again.pulls.map(({ result }) => result), ['unchanged', 'updated'])
    // Nothing but what the design allows was ever sent.
    assert.deepEqual([...new Set(github.writes().map(({ method, path }) => `${method} ${path.replace(/\d+$/, 'n')}`))], [
      'POST /api/v3/repos/acme/website/pulls',
      'PATCH /api/v3/repos/acme/website/pulls/n',
    ])
    assert.ok(github.writes().every(({ body }) => !('state' in body)))
  })

  test('puts a new layer between two others', async () => {
    const { publish: go, facts } = run()
    await go(ask({ name: one, commit: sha('b') }, { name: three, commit: sha('c') }))
    await go(ask({ name: one, commit: sha('b') }, { name: two, commit: sha('d') }, { name: three, commit: sha('e') }))
    assert.deepEqual(github.state.pulls.map(({ head, base }) => [head, base]), [[one, 'main'], [three, two], [two, one]])
    // Leaving one out does not take it out.
    await go(ask({ name: one, commit: sha('b') }, { name: three, commit: sha('f') }))
    assert.equal(facts.branches.find(({ name }) => name === three)!.below, two)
    assert.equal(github.state.pulls[1].base, two)
  })

  test('does not reopen what a person closed, or open another', async () => {
    for (const state of ['CLOSED', 'MERGED'] as const) {
      for (const pullNumber of [1, null]) {
        github.reset()
        github.state.pulls = [hostPull({ number: 1, head: one, state })]
        const { publish: go } = run({ branches: there(branch(one, sha('b'), { pullNumber })) })
        const { pulls } = await go(ask({ name: one, commit: sha('c') }))
        assert.match(pulls[0].note!, /not opened again/)
        assert.deepEqual(github.writes(), [])
      }
    }
  })

  test('leaves the pull requests of others alone', async () => {
    const { publish: go, move } = run({}, async (allowed) => {
      github.state.pulls = [hostPull({ number: 1, head: one, author: 12 })]
      return move(allowed)
    })
    const { pulls } = await go(ask({ name: one, commit: sha('b') }))
    assert.match(pulls[0].note!, /Someone else opened/)
    assert.deepEqual(github.writes(), [])
  })

  test('leaves a draft alone that the starter opened by hand', async () => {
    const byHand = { number: 1, head: one, title: 'By hand', body: 'Mine.', base: 'release' }
    github.state.pulls = [hostPull(byHand)]
    const { publish: go, log } = run({ branches: there(branch(one, sha('b'))) })
    for (const commit of [sha('b'), sha('c')]) {
      const { pulls } = await go(ask({ name: one, commit }))
      assert.match(pulls[0].note!, /#1 for this branch was not opened by this run/)
    }
    assert.deepEqual(github.state.pulls, [hostPull(byHand)])
    assert.deepEqual(github.writes(), [])
    assert.ok(!log.some((line) => line.startsWith('opened')))
  })

  test('takes a draft back whose number was never saved, also next to one made by hand', async () => {
    const first = run()
    await first.publish(ask({ name: one, commit: sha('b') }))
    github.state.pulls.push(hostPull({ number: 2, head: one, base: 'release' }))
    const { pullAttempt } = first.facts.branches[0]
    assert.ok(pullAttempt && github.state.pulls[0].body.includes(pullAttempt))
    // Another attempt, or none: then it is not this run's.
    for (const other of [null, randomUUID()]) {
      const { pulls } = await run({ branches: [branch(one, sha('b'), { pullAttempt: other })] }).publish(ask({ name: one, commit: sha('b'), title: 'New title' }))
      assert.match(pulls[0].note!, /was not opened by this run/)
    }
    const { publish: go, facts } = run({ branches: [branch(one, sha('b'), { pullAttempt })] })
    const { pulls } = await go(ask({ name: one, commit: sha('b'), title: 'New title' }))
    assert.deepEqual(pulls.map(({ number, result }) => [number, result]), [[1, 'updated']])
    assert.equal(facts.branches[0].pullNumber, 1)
    assert.equal(github.state.pulls[1].title, 'A title')
  })

  test('writes nothing if the repository or the run changed while it was looking', async () => {
    for (const pullNumber of [1, null]) {
      for (const change of ['public', 'read only', 'stopped']) {
        github.reset()
        if (pullNumber) github.state.pulls = [hostPull({ number: 1, head: one })]
        const one_ = run({ openedPrivate: true, branches: there(branch(one, sha('b'), { pullNumber })) }, async (allowed) => {
          github.state.before = (_method, path) => {
            if (path !== '/api/graphql') return
            if (change === 'public') Object.assign(github.state.repo, { private: false, visibility: 'public' })
            else if (change === 'read only') github.state.repo.push = false
            else one_.facts.isActive = false
          }
          return one_.move(allowed)
        })
        const { pulls } = await one_.publish(ask({ name: one, commit: sha('b'), title: 'New title' }))
        assert.equal(pulls[0].result, 'skipped', `${pullNumber} ${change}`)
        assert.deepEqual(github.writes(), [], `${pullNumber} ${change}`)
      }
    }
  })

  test('finds a pull request again whose answer was lost', async () => {
    github.state.loseOpening = true
    const { publish: go, log } = run()
    const { pulls } = await go(ask({ name: one, commit: sha('b') }))
    assert.deepEqual(pulls, [{ branch: one, number: 1, result: 'opened', note: undefined }])
    assert.equal(github.state.pulls.length, 1)
    assert.ok(log.includes('opened 1'))
  })

  test('never opens an ordinary one where drafts are not available', async () => {
    github.state.noDrafts = true
    const { publish: go } = run()
    const { answer, pulls } = await go(ask({ name: one, commit: sha('b') }, { name: two, commit: sha('c') }))
    assert.match(answer.message, /Drafts may not be available/)
    assert.equal(pulls.length, 1)
    assert.ok(github.writes().every(({ body }) => body.draft === true))
    assert.deepEqual(github.state.pulls, [])
  })

  test('warns when a pull request left draft during the push, and does not touch it', async () => {
    const { publish: go, move } = run({ branches: there(branch(one, sha('b'), { pullNumber: 1 })) }, async (allowed) => {
      github.state.pulls[0].draft = false
      return move(allowed)
    })
    github.state.pulls = [hostPull({ number: 1, head: one })]
    const { pulls, warnings } = await go(ask({ name: one, commit: sha('c'), title: 'New title' }))
    assert.match(warnings.join(), /#1 was taken out of draft.+may have got in/)
    assert.equal(pulls[0].result, 'skipped')
    assert.deepEqual(github.writes(), [])
  })

  test('opens nothing once the run was stopped or marked in the meantime', async () => {
    for (const change of [{ isActive: false }, { openedPrivate: true }]) {
      github.reset()
      Object.assign(github.state.repo, { private: false, visibility: 'public' })
      const one_ = run({}, async (allowed) => {
        Object.assign(one_.facts, change)
        return one_.move(allowed)
      })
      const { answer, pulls } = await one_.publish(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, true)
      assert.equal(pulls[0].result, 'skipped')
      assert.deepEqual(github.writes(), [])
    }
  })

  test('opens no missing draft for commits that are pushed already once there may be forks', async () => {
    const changes: Partial<typeof github.state.repo>[] = [{ fork: true }, { forks_count: 1 }, { fork: undefined }, { forks_count: undefined }]
    for (const change of changes) {
      github.reset()
      const { publish: go, pushes, log } = run({ branches: there(branch(one, sha('b'))) })
      Object.assign(github.state.repo, change)
      const { answer } = await go(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, false, JSON.stringify(change))
      assert.match(answer.message, /is a fork or has forks/)
      assert.match(log.join(), /^refused/)
      assert.deepEqual(pushes, [])
      assert.deepEqual(github.writes(), [])
    }
  })

  test('opens and edits nothing when a fork appears after the push was decided', async () => {
    // A new branch, one whose draft is missing, and one whose draft would get another title.
    for (const start of ['new', 'missing', 'open']) {
      for (const moment of ['during the push', 'while looking for the pull request']) {
        github.reset()
        const branches = start === 'new' ? [] : there(branch(one, sha('b'), { pullNumber: start === 'open' ? 1 : null }))
        if (start === 'open') github.state.pulls = [hostPull({ number: 1, head: one })]
        const { publish: go, move } = run({ branches }, async (allowed) => {
          if (moment === 'during the push') github.state.repo.forks_count = 1
          else github.state.before = (_method, path) => void (path === '/api/graphql' && (github.state.repo.forks_count = 1))
          return move(allowed)
        })
        const { answer, pulls } = await go(ask({ name: one, commit: sha('b'), title: 'New title' }, { name: two, commit: sha('c') }))
        const what = `${start}, ${moment}`
        assert.equal(answer.ok, true, what)
        // The branch on top gets none either.
        assert.deepEqual(pulls.map(({ branch: name, result }) => [name, result]), [[one, 'skipped']], what)
        assert.match(pulls[0].note!, /is a fork or has forks/, what)
        assert.deepEqual(github.writes(), [], what)
      }
    }
  })

  test('passes on why the runner refused, and which branches moved', async () => {
    const refusing = run({}, async () => ({ result: 'refused', reason: 'Because.' }))
    assert.deepEqual((await refusing.publish(ask({ name: one, commit: sha('b') }))).answer, { ok: false, message: 'Because.' })
    assert.deepEqual(refusing.log, ['started', 'refused : Because.'])
    const moved = run({ branches: [branch(two, sha('b'))] })
    await moved.publish(ask({ name: two, commit: sha('c') }))
    assert.match(moved.log.join(), new RegExp(`^refused ${two}: `))
    assert.deepEqual(github.writes(), [])
    // Tokens were made for both, and none is left.
    assert.equal(github.state.narrowTokens.size, 0)
  })

  test('warns when it cannot check for that after the push', async () => {
    const { publish: go, move } = run({ branches: there(branch(one, sha('b'), { pullNumber: 1 })) }, async (allowed) => {
      github.state.fails = (_method, path) => path === '/api/graphql'
      return move(allowed)
    })
    github.state.pulls = [hostPull({ number: 1, head: one })]
    const { answer, warnings } = await go(ask({ name: one, commit: sha('c') }))
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /could not check whether a pull request with .+1-schema/)
    // The push did arrive, and the agent is told both.
    assert.equal(answer.ok, true)
    assert.ok(answer.message.includes(warnings[0]))
  })

  test('is off until the code host has been tried', async () => {
    assert.deepEqual(provenHosts, [], 'Adding a host needs the results of the trial in docs/agents-publishing.md')
    for (const proven of [provenHosts, ['https://github.com']]) {
      const { publish: go, log, pushes } = run({}, undefined, proven)
      const { answer } = await go(ask({ name: one, commit: sha('b') }))
      assert.match(answer.message, /not available yet/)
      assert.match(log.join(), /^refused/)
      assert.deepEqual(pushes, [])
    }
    // Without a list, as the real caller does it, and also for the token alone.
    await assert.rejects(withPushToken((await loadConnection(connectionId))!, repo, { workflows: false }, async () => assert.fail('used')), /not available yet/)
    assert.deepEqual(github.state.requests, [])
  })

  test('repeats nothing secret of what the code host says when it fails', async (t) => {
    const logged: unknown[][] = []
    t.mock.method(console, 'error', (...args: unknown[]) => void logged.push(args))
    const root = '/api/v3/repos/acme/website'
    const failures: ((method: string, path: string) => boolean)[] = [
      (_method, path) => path.endsWith('/scoped'),
      (_method, path) => path === '/api/v3/user/installations',
      (method, path) => method === 'DELETE' && path.includes('/applications/'),
      (_method, path) => path === root,
      (_method, path) => path.startsWith(`${root}/git/ref/`),
      (_method, path) => path === '/api/graphql',
      (method, path) => method === 'POST' && path === `${root}/pulls`,
    ]
    for (const [i, fails] of failures.entries()) {
      github.reset()
      github.state.fails = fails
      const made: string[] = []
      const { publish: go, log, move } = run({}, async (allowed) => (made.push(allowed.token), move(allowed)))
      const outcome = await go(ask({ name: one, commit: sha('b') }))
      const all = JSON.stringify([outcome, log, logged.map((args) => args.map(String))])
      for (const secret of [personToken, app.secret, Buffer.from(`${app.id}:${app.secret}`).toString('base64'), 'ghu_narrow', ...made]) {
        assert.ok(!all.includes(secret), `failure ${i}`)
      }
      assert.ok(!all.includes('refused {'), `failure ${i} repeats the answer`)
    }
    assert.match(String(logged[0]?.[0]), /may not have been cancelled/)
  })

  test('does not take a branch for its own when nobody knows who made it', async () => {
    const unknown = { result: 'unknown' as const }
    // Everything is where it should be, for a new branch and for one that moves.
    for (const branches of [[], [branch(one, sha('a'))]]) {
      github.reset()
      there(...branches)
      const arrived = run({ branches: structuredClone(branches) }, async (allowed) => (arrived.move(allowed), unknown))
      const { answer, warnings } = await arrived.publish(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, false)
      assert.match(warnings.join(), /A person has to look at the branches/)
      assert.deepEqual(arrived.log, ['started', 'unclear'])
      assert.deepEqual(arrived.facts.branches, branches)
      // Nothing more, on this branch or another, until a person has settled it. Not even a token.
      const before = github.state.requests.length
      assert.equal((await arrived.publish(ask({ name: two, commit: sha('c') }))).answer.ok, false)
      assert.equal((await arrived.publish(ask({ name: two, commit: sha('c') }))).answer.ok, false)
      assert.ok(arrived.facts.hasUnclearPush, 'being refused does not settle it')
      assert.equal(arrived.pushes.length, 1)
      assert.equal(github.state.requests.slice(before).filter(({ path }) => path.includes('/applications/')).length, 0)
      assert.deepEqual(github.writes(), [])
    }
  })

  test('decides the same with real git, whether the push arrived or someone else was first', async () => {
    for (const isOurs of [true, false]) {
      github.reset()
      const world = await GitWorld.open()
      try {
        const commit = world.commit({ a: '1' })
        if (isOurs) world.plan({ when: 'receive', loseAnswer: true })
        else {
          world.git(world.work, ['push', '--quiet', world.host, `${commit}:refs/heads/elsewhere`])
          world.plan({ when: 'receive', run: [['update-ref', `refs/heads/${one}`, commit]] })
        }
        const one_ = run({ startingCommit: world.start }, async (allowed) => {
          const real = { ...allowed, url: world.url, token: gitToken }
          const checked = world.check(real)
          assert.equal(checked.result, 'checked')
          const result = world.push(real, checked.pack)
          // What the API sees from now on is what is really there.
          for (const [ref, at] of Object.entries(world.refs())) github.state.branches.set(ref.replace('refs/heads/', ''), at)
          return result
        })
        const { answer } = await one_.publish(ask({ name: one, commit }))
        assert.equal(world.refs()[`refs/heads/${one}`], commit)
        assert.equal(answer.ok, false)
        assert.deepEqual(one_.log, ['started', 'unclear'])
        assert.deepEqual(one_.facts.branches, [])
        assert.deepEqual(github.writes(), [])
      } finally {
        world.close()
      }
    }
  })

  test('treats a push that arrives late like one of someone else', async () => {
    const late = run({}, async () => ({ result: 'unknown' }))
    assert.match((await late.publish(ask({ name: one, commit: sha('b') }))).answer.message, /has not arrived/)
    github.state.branches.set(one, sha('b'))
    assert.match((await late.publish(ask({ name: one, commit: sha('b') }))).answer.message, /did not create it/)
    assert.equal(late.pushes.length, 1)
  })

  test('looks at the branches when nobody knows whether a push arrived', async () => {
    const unknown = { result: 'unknown' as const }
    const lost = run({}, async () => unknown)
    assert.match((await lost.publish(ask({ name: two, commit: sha('b') }))).answer.message, /has not arrived/)
    const odd = run({}, async () => (github.state.branches.set(three, sha('9')), unknown))
    assert.equal((await odd.publish(ask({ name: three, commit: sha('b') }))).answer.ok, false)
    assert.deepEqual(odd.log, ['started', 'unclear'])
    github.state.branches.set(one, sha('b'))
    const half = await asAda((actor) => settlePush(host, actor, repo, { branches: [
      { name: one, commit: sha('b'), expected: null, mayRewrite: true, above: [] },
      { name: two, commit: sha('b'), expected: null, mayRewrite: true, above: [] },
    ] }))
    assert.deepEqual(half, unknown)
  })
})

test('the committer is the address GitHub gives the account', () => {
  assert.equal(committerEmail({ id: '11', name: 'ada' }, 'https://github.com'), '11+ada@users.noreply.github.com')
  assert.equal(committerEmail({ id: '11', name: 'ada' }, 'https://git.example.com'), '11+ada@users.noreply.git.example.com')
})