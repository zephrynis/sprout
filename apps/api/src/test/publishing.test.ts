/** What the API lets an agent publish, the token it is pushed with, and the draft pull requests afterwards. */
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { after, before, beforeEach, describe, test } from 'node:test'
// Both sides must agree on what a push looks like, so this is the runner's own check of it.
import { allowedPushSchema } from '../../../runner/src/input.ts'
import { GitWorld, token as gitToken } from '../../../runner/src/test/git-world.ts'
import type { AllowedPush, PublishRequest, PublishSteps, PushResult, RunBranch, RunFacts } from '../agents/publishing.ts'
import type { Auth } from '../auth.ts'
import { closeDatabase, signUpOwner } from './helpers.ts'
import { client as app, hostPull, personToken, startPublishingHost } from './publishing-host.ts'

const { withPushToken } = await import('../agents/push-token.ts')
const { publishProblem } = await import('../agents/publish-preview.ts')
const { provenHosts } = await import('../agents/provider-trial.ts')
const { committerEmail, decidePush, findFrozen, publish, settlePush } = await import('../agents/publishing.ts')
const { actAs } = await import('../connections/actor.ts')
const { loadConnection, sealConnection, sealIntegration } = await import('../connections/credentials.ts')
const { githubPublishing: host } = await import('../connections/providers/github-publishing.ts')
const { eq } = await import('drizzle-orm')
const { db } = await import('../db/client.ts')
const { connections, integrations } = await import('../db/schema.ts')

const repo = { hostId: '1', name: 'acme/website' }
const prefix = 'sprout/spr-57-k3f9'
const [one, two, three] = [`${prefix}/1-schema`, `${prefix}/2-api`, `${prefix}/3-page`]
const sha = (letter: string) => letter.repeat(40)

let github: Awaited<ReturnType<typeof startPublishingHost>>
let auth: Auth
const integrationId = randomUUID()
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
const connectionId = randomUUID()

before(async () => {
  process.env.SPROUT_SECRET_KEY ??= randomBytes(32).toString('base64')
  github = await startPublishingHost()
  const { session } = await signUpOwner('Ada')
  auth = { user: session.user, sessionId: 'a-session', role: 'owner' } as Auth
  await db.insert(integrations).values({
    ...{ id: integrationId, provider: 'github', name: 'GitHub', baseUrl: github.baseUrl, allowPrivateNetwork: true },
    ...{ config: { clientId: app.id, appId: '7' }, secrets: sealIntegration(integrationId, { clientSecret: app.secret, privateKey }) },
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
  ...{ committerEmail: '11+ada@users.noreply.github.com', branches: [], continues: null },
  ...given,
})
const branch = (name: string, commit: string, given: Partial<RunBranch> = {}): RunBranch => ({
  name, commit, below: null, changedByOthers: false, takenOver: false, pullNumber: null, pullAttempt: null, ...given,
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
function run(given: Partial<RunFacts> = {}, push?: (allowed: AllowedPush) => Promise<PushResult>, list: readonly string[] | null = [github.baseUrl]) {
  // Null: as the real caller does it.
  const proven = list ?? undefined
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
  return { facts, log, pushes, move, publish: (request: PublishRequest, earlier?: PushResult) => asAda((actor) => publish({ ...steps, actor }, request, earlier)) }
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
  })

  test('refuses every repository that is not surely public', async () => {
    const request = ask({ name: one, commit: sha('b') })
    const changes: Partial<typeof github.state.repo>[] = [
      { private: true, visibility: 'private' }, { private: true, visibility: 'internal' },
      // Where the two do not agree, or one is missing.
      { private: true, visibility: 'public' }, { visibility: 'private' }, { visibility: undefined },
    ]
    for (const change of changes) {
      github.reset()
      Object.assign(github.state.repo, change)
      const what = JSON.stringify(change)
      for (const facts of [factsWith(), factsWith({ openedPrivate: true, allowPrivateToPublic: true })]) await assert.rejects(decide(facts, request), /only to public repositories/, what)
      const { publish: go, pushes, log } = run()
      assert.match((await go(request)).answer.message, /only to public repositories/, what)
      assert.match(log.join(), /^refused/)
      assert.deepEqual([pushes, github.writes()], [[], []])
      // Not even a token is asked for.
      assert.ok(github.state.requests.every(({ path }) => !path.includes('/applications/')), what)
    }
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

  test('cannot be ruled out on forks or with incomplete fork metadata', async () => {
    const facts = factsWith({ branches: there(branch(one, sha('b'))) })
    const changes: Partial<typeof github.state.repo>[] = [{ fork: true }, { fork: undefined }, { forks_count: undefined }]
    for (const change of changes) {
      github.reset()
      there(branch(one, sha('b')))
      Object.assign(github.state.repo, change)
      await assert.rejects(frozen(), /is a fork or GitHub/, JSON.stringify(change))
      for (const name of [one, two]) await assert.rejects(decide(facts, ask({ name, commit: sha('c') })), /is a fork or GitHub/)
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

describe('going on with a pull request', () => {
  const next = ask({ name: one, commit: sha('c') })
  /** A follow-up on #1, in a repository with forks. */
  function followUp(given: Partial<RunFacts> = {}, push?: Parameters<typeof run>[1]) {
    github.reset()
    github.state.repo.forks_count = 3
    github.state.pulls = [hostPull({ number: 1, head: one })]
    const branches = there(branch(one, sha('b'), { takenOver: true, pullNumber: 1 }), branch(two, sha('e'), { takenOver: true, below: one }))
    return run({ branches, continues: { branch: one, pullNumber: 1 }, ...given }, push)
  }

  test('adds commits to its branch on an original with forks, more than once, and never rewrites it', async () => {
    const { publish: go, pushes, log } = followUp()
    for (const commit of [sha('c'), sha('d')]) {
      const { answer, warnings, pulls } = await go(ask({ name: one, commit, title: 'Another title' }))
      assert.deepEqual([answer.ok, warnings, pulls.map(({ number, result }) => [number, result])], [true, [], [[1, 'unchanged']]], answer.message)
      // Otherwise the runner would put what is left on other branches, which this run may not publish to.
      assert.equal(answer.freshBranchesOnly, undefined)
      assert.doesNotMatch(answer.message, /fresh/)
    }
    assert.deepEqual(pushes.map(({ branches }) => branches.map(({ name, expected, mayRewrite }) => [name, expected, mayRewrite])), [
      [[one, sha('b'), false]],
      [[one, sha('c'), false]],
    ])
    assert.deepEqual(log, ['started', 'pushed', 'started', 'pushed'])
    assert.deepEqual(github.writes(), [])
  })

  test('goes on when the first fork appears during the push', async () => {
    const { publish: go, move } = followUp({}, async (allowed) => {
      github.state.repo.forks_count = 1
      return move(allowed)
    })
    github.state.repo.forks_count = 0
    const { answer, warnings } = await go(next)
    assert.deepEqual([answer.ok, answer.freshBranchesOnly, warnings], [true, undefined, []])
  })

  test('is still refused for everything Sprout can see, with forks or without', async () => {
    const { state } = github
    const cases: [string, () => void, RegExp][] = [
      ['a fork', () => (state.repo.fork = true), /is a fork or GitHub/],
      ['no word on whether it is a fork', () => (state.repo.fork = undefined), /is a fork or GitHub/],
      ['no number of forks', () => (state.repo.forks_count = undefined), /is a fork or GitHub/],
      ['private', () => Object.assign(state.repo, { private: true, visibility: 'private' }), /only to public/],
      ['not surely public', () => (state.repo.visibility = undefined), /only to public/],
      ['read only', () => (state.repo.push = false), /cannot change/],
      ['archived', () => (state.repo.archived = true), /cannot change/],
      ['the default branch', () => (state.repo.default_branch = one), /is now the default branch/],
      ['no word on the default branch', () => (state.repo.default_branch = null), /does not say which branch/],
      ['a protected branch', () => (state.protectedBranches = [one]), /1-schema is protected in acme\/website/],
      ['rules that cannot be read', () => (state.fails = (_method, path) => path.includes('/branches/')), /\(500\)/],
      ['merged', () => (state.pulls[0].state = 'MERGED'), /#1 is merged/],
      ['closed', () => (state.pulls[0].state = 'CLOSED'), /#1 is closed/],
      ['gone', () => (state.pulls = []), /#1 is no longer there/],
      ['from a fork, with the same name', () => (state.pulls[0].headRepo = 77), /#1 is no longer there/],
      ['ready for review', () => (state.pulls[0].draft = false), /#1 is no longer a draft/],
      ['merging by itself', () => (state.pulls[0].autoMerge = true), /#1 is set to merge/],
      ['in a queue', () => (state.pulls[0].queued = true), /#1 is in a merge queue/],
      ['another ready one from it', () => state.pulls.push(hostPull({ number: 2, head: one, base: 'release', draft: false })), /#2 is no longer a draft/],
      ['a ready one on top', () => state.pulls.push(hostPull({ number: 2, head: two, base: one, draft: false })), /#2 is no longer a draft/],
      ['moved by someone else', () => state.branches.set(one, sha('9')), /Sync first/],
      ['deleted', () => state.branches.delete(one), /Sync first/],
    ]
    for (const forks of [0, 3]) {
      for (const [what, change, reason] of cases) {
        const { publish: go, pushes } = followUp()
        state.repo.forks_count = forks
        change()
        const at = state.branches.get(one)
        const { answer } = await go(next)
        assert.equal(answer.ok, false, what)
        assert.match(answer.message, reason, what)
        assert.deepEqual([pushes, github.writes(), state.branches.get(one)], [[], [], at], what)
        assert.equal(state.narrowTokens.size, 0, what)
      }
    }
  })

  test('is refused for a branch that was protected while deciding', async () => {
    const { publish: go, pushes } = followUp()
    github.state.before = (_method, path) => void (path === '/api/graphql' && (github.state.protectedBranches = [one]))
    assert.match((await go(next)).answer.message, /is protected/)
    assert.deepEqual(pushes, [])
  })

  test('covers no other branch, and none that the run did not take over', async () => {
    for (const request of [ask({ name: two, commit: sha('f') }), ask({ name: three, commit: sha('f') }), ask({ name: one, commit: sha('c') }, { name: two, commit: sha('f') })]) {
      const { publish: go, pushes } = followUp()
      assert.match((await go(request)).answer.message, /can only publish to .+1-schema/)
      assert.deepEqual(pushes, [])
    }
    const { publish: go, pushes, facts } = followUp()
    facts.branches[0].takenOver = false
    assert.match((await go(next)).answer.message, /has forks/)
    assert.deepEqual(pushes, [])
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
    assert.deepEqual(body, { access_token: personToken, target: 'acme', repository_ids: [1], permissions: { metadata: 'read', contents: 'write' } })
    await narrow(true)
    assert.deepEqual(github.state.requests.findLast(({ path }) => path.endsWith('/scoped'))!.body.permissions, { metadata: 'read', contents: 'write', workflows: 'write' })
    // Whether GitHub repeats what every token has does not matter.
    github.state.scoped = { permissions: { contents: 'write' } }
    assert.ok(await narrow())
  })

  test('says what is wrong when GitHub makes none, or another one', async () => {
    const cases: [typeof github.state.scoped, RegExp][] = [
      [{ status: 401 }, /client secret/],
      [{ status: 404 }, /\(404\).+Connecting the GitHub account again/],
      [{ status: 422 }, /\(422\).+"Contents: read and write"/],
      [{ permissions: { metadata: 'read', contents: 'write', issues: 'read' } }, /not used: with metadata: read, contents: write, issues: read/],
    ]
    for (const [scoped, reason] of cases) {
      github.reset()
      github.state.scoped = scoped
      await assert.rejects(narrow(false, async () => assert.fail('used')), { name: 'Error', message: reason }, JSON.stringify(scoped))
    }
  })

  test('is used however many repositories it reaches, and only for the one of the run', async (t) => {
    const warned = t.mock.method(console, 'warn', () => {})
    github.state.scoped = { selection: 'all' }
    const { publish: go, pushes } = run()
    const { answer } = await go(ask({ name: one, commit: sha('b') }))
    assert.equal(answer.ok, true, answer.message)
    assert.match(String(warned.mock.calls[0].arguments[0]), /did not limit a token/)
    assert.deepEqual(pushes.map(({ url }) => url), [`${github.baseUrl}/acme/website.git`])
    assert.deepEqual(github.state.cancelled, [pushes[0].token])
    // GitHub lists what the person can reach, whatever was asked for. So it is not asked.
    assert.ok(!github.state.requests.some(({ path }) => path.includes('/installations')))

    // The agent names a repository, and that never becomes the address.
    const other = await go({ ...ask({ name: one, commit: sha('c') }), repository: 'acme/other' })
    assert.match(other.answer.message, /cannot publish to acme\/other/)
    assert.equal(pushes.length, 1)
  })

  test('is not used if the repository was made private since it was made', async () => {
    github.state.before = (_method, path) => {
      if (path.endsWith('/scoped')) Object.assign(github.state.repo, { private: true, visibility: 'private' })
    }
    const { publish: go, pushes } = run()
    assert.match((await go(ask({ name: one, commit: sha('b') }))).answer.message, /only to public repositories/)
    assert.deepEqual(pushes, [])
    assert.equal(github.state.cancelled.length, 1)
  })

  test('is made from the sign-in as it is now, and only while it is the same account', async () => {
    const loaded = (await loadConnection(connectionId))!
    const go = () => withPushToken(loaded, repo, { workflows: false }, async (token) => token, [github.baseUrl])
    const set = (changes: object) => db.update(connections).set(changes).where(eq(connections.id, connectionId))
    // What was read earlier has a token that was renewed since.
    const old = { ...loaded, connection: { ...loaded.connection, secrets: sealConnection(connectionId, { accessToken: 'ghu_ended' }) } }
    assert.ok(await withPushToken(old, repo, { workflows: false }, async (token) => token, [github.baseUrl]))
    await set({ accountId: '12' })
    try {
      await assert.rejects(go(), /no longer theirs/)
    } finally {
      await set({ accountId: '11' })
    }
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

test('says before the start why a run could not publish', async () => {
  const ask = async (proven: readonly string[] = [github.baseUrl]) => {
    const { integration } = (await loadConnection(connectionId))!
    return publishProblem(auth, integration, { id: randomUUID(), ...repo } as Parameters<typeof publishProblem>[2], proven)
  }
  assert.match((await ask([]))!, /cannot publish to this code host yet/)
  const { granted } = github.state
  for (const lacks of ['contents', 'pull_requests']) {
    github.state.granted = { ...granted, [lacks]: 'read' }
    assert.match((await ask())!, /The GitHub App needs/, lacks)
  }
  github.reset()
  assert.equal(await ask(), null)
  github.state.repo.forks_count = 1
  assert.equal(await ask(), null)
  const changes: [Partial<typeof github.state.repo>, RegExp][] = [[{ private: true, visibility: 'private' }, /only to public/], [{ fork: true }, /is a fork/]]
  for (const [change, reason] of changes) {
    github.reset()
    Object.assign(github.state.repo, change)
    assert.match((await ask())!, reason)
  }
  github.reset()
  github.state.fails = () => true
  assert.match((await ask())!, /could not find out.+\(500\)/)
  github.reset()
  await db.update(connections).set({ method: 'token' }).where(eq(connections.id, connectionId))
  try {
    assert.match((await ask())!, /connected with an access token/)
  } finally {
    await db.update(connections).set({ method: 'oauth' }).where(eq(connections.id, connectionId))
  }
  assert.deepEqual(github.writes(), [])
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

  test('never pushes to a branch that was made the default one since the last push', async () => {
    for (const moment of ['between', 'while deciding']) {
      github.reset()
      const { publish: go, pushes, log } = run()
      assert.equal((await go(ask({ name: one, commit: sha('b') }))).answer.ok, true)
      const promote = () => void (github.state.repo.default_branch = one)
      if (moment === 'between') promote()
      else github.state.before = (_method, path) => void (path === '/api/graphql' && promote())
      const written = github.writes().length
      // Its commit is unchanged, so nothing else would notice. Nor does another branch go without it.
      for (const request of [ask({ name: one, commit: sha('c') }), ask({ name: one, commit: sha('c') }, { name: two, commit: sha('d') })]) {
        const { answer } = await go(request)
        assert.equal(answer.ok, false, moment)
        assert.match(answer.message, /1-schema is now the default branch/, moment)
      }
      assert.deepEqual([pushes.length, github.writes().length, github.state.branches.get(one)], [1, written, sha('b')], moment)
      assert.match(log.at(-1)!, /^refused : /)
      github.state.before = null
      github.state.repo.default_branch = 'main'
      assert.equal((await go(ask({ name: one, commit: sha('c') }))).answer.ok, true, moment)
    }
  })

  test('pushes nothing if GitHub does not say which branch is the default one', async () => {
    for (const missing of [undefined, null, '']) {
      github.reset()
      github.state.repo.default_branch = missing
      const { publish: go, pushes } = run()
      assert.match((await go(ask({ name: one, commit: sha('b') }))).answer.message, /does not say which branch/)
      assert.deepEqual([pushes, github.writes()], [[], []])
    }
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
      for (const change of ['private', 'read only', 'stopped']) {
        github.reset()
        if (pullNumber) github.state.pulls = [hostPull({ number: 1, head: one })]
        const one_ = run({ branches: there(branch(one, sha('b'), { pullNumber })) }, async (allowed) => {
          github.state.before = (_method, path) => {
            if (path !== '/api/graphql') return
            if (change === 'private') Object.assign(github.state.repo, { private: true, visibility: 'private' })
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

  test('says why GitHub opened no draft, without repeating it, and tells the starter', async () => {
    const said = (message: string) => ({ message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message }] })
    const cases: [number, unknown, RegExp][] = [
      [422, said(`No commits between main and ${one}`), /nothing that the target does not have/],
      [422, said('A pull request already exists for acme:x.'), /there is one already/],
      [422, said('Draft pull requests are not supported in this repository.'), /Drafts are not available/],
      [422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }] }, /does not find one of the two branches/],
      [403, { message: 'Resource not accessible by integration' }, /"Pull requests: read and write"/],
    ]
    for (const [status, body, reason] of cases) {
      github.reset()
      github.state.openingFails = { status, body }
      const { answer, warnings, pulls } = await run().publish(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, true)
      assert.equal(pulls[0].number, null)
      for (const text of [answer.message, warnings.join()]) assert.match(text, reason)
      assert.match(warnings[0], /was pushed, but got no pull request/)
      assert.ok(!answer.message.includes('Validation Failed') && !answer.message.includes('Resource not'))
    }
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

  test('resumes a fresh stack with forks after opening one or both drafts without pushing again', async () => {
    github.state.repo.forks_count = 1
    const { publish: go, pushes, facts } = run()
    const request = ask({ name: one, commit: sha('b') }, { name: two, commit: sha('c') })
    await go(ask(request.branches[0]))
    facts.branches.push(...there(branch(two, sha('c'), { below: one })))
    const earlier: PushResult = {
      result: 'pushed',
      branches: request.branches.map(({ name, commit }) => ({ name, before: null, after: commit, rewritten: false })),
    }
    for (const expected of ['opened', 'unchanged']) {
      const { pulls, warnings, answer } = await go(request, earlier)
      assert.equal(answer.freshBranchesOnly, true)
      assert.deepEqual(warnings, [])
      assert.deepEqual(pulls.map(({ result, number }) => [result, number]), [['unchanged', 1], [expected, 2]])
    }
    assert.equal(github.state.pulls[1].base, one)
    assert.equal(pushes.length, 1)
    assert.equal(github.writes().length, 2)
  })

  test('allows only fresh stacks on originals with forks, even for the same run', async () => {
    github.state.repo.forks_count = 3
    const { publish: go, pushes } = run()
    const first = await go(ask({ name: one, commit: sha('b') }, { name: two, commit: sha('c') }))
    assert.equal(first.answer.ok, true, first.answer.message)
    assert.equal(first.answer.freshBranchesOnly, true)
    assert.match(first.answer.message, /only fresh branches/)
    assert.deepEqual(first.warnings, [])
    assert.deepEqual(pushes[0].branches.map(({ expected }) => expected), [null, null])
    assert.deepEqual(github.state.pulls.map(({ head, base, draft }) => [head, base, draft]), [[one, 'main', true], [two, one, true]])
    for (const request of [
      ask({ name: one, commit: sha('d') }),
      ask({ name: one, commit: sha('b'), title: 'Changed' }),
      ask({ name: two, commit: sha('c') }, { name: three, commit: sha('d') }),
    ]) {
      const { answer } = await go(request)
      assert.equal(answer.ok, false)
      assert.match(answer.message, /fresh branch/)
    }
    assert.equal(pushes.length, 1)
    assert.equal(github.writes().length, 2)
    await assert.rejects(decide(factsWith(), ask({ name: one, commit: sha('b') })), /already exists/)
    github.state.pulls = [hostPull({ number: 3, head: three, draft: false })]
    await assert.rejects(decide(factsWith(), ask({ name: three, commit: sha('d') })), /no longer a draft/)
  })

  test('opens no missing draft on a fork or with incomplete fork metadata', async () => {
    const changes: Partial<typeof github.state.repo>[] = [{ fork: true }, { fork: undefined }, { forks_count: undefined }]
    for (const change of changes) {
      github.reset()
      const { publish: go, pushes, log } = run({ branches: there(branch(one, sha('b'))) })
      Object.assign(github.state.repo, change)
      const { answer } = await go(ask({ name: one, commit: sha('b') }))
      assert.equal(answer.ok, false, JSON.stringify(change))
      assert.match(answer.message, /is a fork or GitHub/)
      assert.match(log.join(), /^refused/)
      assert.deepEqual(pushes, [])
      assert.deepEqual(github.writes(), [])
    }
  })

  test('when the first fork appears during a push, only new branches get drafts and existing moves get a warning', async () => {
    for (const fresh of [true, false]) {
      github.reset()
      const branches = fresh ? [] : there(branch(one, sha('b')))
      const { publish: go, move } = run({ branches }, async (allowed) => {
        github.state.repo.forks_count = 1
        return move(allowed)
      })
      const { pulls, warnings } = await go(ask({ name: one, commit: sha('c') }))
      assert.equal(pulls[0].result, fresh ? 'opened' : 'skipped')
      if (fresh) assert.deepEqual(warnings, [])
      else assert.match(warnings.join(), /could not check/)
    }
  })

  test('opens and edits nothing for existing branches when a fork appears after the push was decided', async () => {
    for (const start of ['missing', 'open']) {
      for (const moment of ['during the push', 'while looking for the pull request']) {
        github.reset()
        const branches = there(branch(one, sha('b'), { pullNumber: start === 'open' ? 1 : null }))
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
        assert.match(pulls[0].note!, /has forks/, what)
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
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /was pushed, but got no pull request/)
    assert.match(warnings[1], /could not check whether a pull request with .+1-schema/)
    // The push did arrive, and the agent is told both.
    assert.equal(answer.ok, true)
    assert.ok(answer.message.includes(warnings[1]))
  })

  test('is off for every code host but github.com', async () => {
    assert.deepEqual(provenHosts, ['https://github.com'], 'Adding another host needs the trial in docs/agents-publishing.md, or a decision like the one there')
    for (const proven of [provenHosts, []]) {
      const { publish: go, log, pushes } = run({}, undefined, proven)
      const { answer } = await go(ask({ name: one, commit: sha('b') }))
      assert.match(answer.message, /cannot publish to this code host yet/)
      assert.match(log.join(), /^refused/)
      assert.deepEqual(pushes, [])
    }
    // Without a list, as the real caller does it, and also for the token alone.
    await assert.rejects(withPushToken((await loadConnection(connectionId))!, repo, { workflows: false }, async () => assert.fail('used')), /cannot publish to this code host yet/)
    assert.deepEqual(github.state.requests, [])
  })

  test('is on for github.com, at the addresses that GitHub documents', async (t) => {
    const asked = new Set<string>()
    // Every request to GitHub ends at the stand-in, which has the addresses of an Enterprise Server.
    const { request } = http
    t.mock.method(dns, 'lookup', async () => [{ address: '140.82.112.3', family: 4 }])
    t.mock.method(https, 'request', (url: URL, options: http.RequestOptions, done: (response: http.IncomingMessage) => void) => {
      asked.add(`${options.method} ${url.origin}${url.pathname.replace(/\/\d+(?=\/|$)/g, '/n')}`)
      const path = url.pathname === '/graphql' ? '/api/graphql' : `/api/v3${url.pathname}`
      const { lookup: _, ...rest } = options
      return request(`${github.baseUrl}${path}${url.search}`, rest, done)
    })
    syncBuiltinESMExports()
    const set = (baseUrl: string, allowPrivateNetwork: boolean) => db.update(integrations).set({ baseUrl, allowPrivateNetwork }).where(eq(integrations.id, integrationId))
    await set('https://github.com', false)
    try {
      const { publish: go, pushes, move } = run({}, async (allowed) => {
        // What the runner would really get.
        assert.ok(allowedPushSchema.safeParse(allowed).success)
        return move(allowed)
      }, null)
      const { answer, warnings } = await go(ask({ name: one, commit: sha('b') }))
      assert.deepEqual([answer.ok, warnings], [true, []], answer.message)
      assert.equal((await go(ask({ name: one, commit: sha('c'), title: 'Another' }))).answer.ok, true)
      assert.equal(pushes[0].url, 'https://github.com/acme/website.git')
      assert.deepEqual(github.state.pulls.map(({ head, draft, title }) => [head, draft, title]), [[one, true, 'Another']])
      assert.equal(github.state.narrowTokens.size, 0)
      const api = 'https://api.github.com'
      assert.deepEqual([...asked].sort(), [
        `DELETE ${api}/applications/${app.id}/token`,
        `GET ${api}/repos/acme/website`,
        `GET ${api}/repos/acme/website/git/ref/heads/${one}`,
        `PATCH ${api}/repos/acme/website/pulls/n`,
        `POST ${api}/applications/${app.id}/token/scoped`,
        `POST ${api}/graphql`,
        `POST ${api}/repos/acme/website/pulls`,
      ])
    } finally {
      await set(github.baseUrl, true)
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
  })

  test('repeats nothing secret of what the code host says when it fails', async (t) => {
    const logged: unknown[][] = []
    t.mock.method(console, 'error', (...args: unknown[]) => void logged.push(args))
    const root = '/api/v3/repos/acme/website'
    const failures: ((method: string, path: string) => boolean)[] = [
      (_method, path) => path.endsWith('/scoped'),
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
