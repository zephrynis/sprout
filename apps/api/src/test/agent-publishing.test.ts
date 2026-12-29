/**
 * Publishing from a run: from what its agent asks for to the drafts and the answer, and what happens
 * when the API or the runner goes away in the middle, a push has an unknown end or the run is stopped.
 * The runner's server is the real one with its in-memory stand-in behind it, and GitHub is a stand-in.
 * What is refused is in publishing.test.ts, and what git and the containers do in `apps/runner`.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, test } from 'node:test'
import { asc, eq, sql } from 'drizzle-orm'
import { type AgentStep, FakeRunner, FakeWorld } from '../../../runner/src/fake.ts'
import type { AllowedPush, Answer, PublishResult, RequestId, RunId, Stage, StageInput, WorkInput } from '../../../runner/src/runner.ts'
import { createRunnerServer } from '../../../runner/src/server.ts'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'
import { client as app, personToken, startPublishingHost } from './publishing-host.ts'

const { db } = await import('../db/client.ts')
const {
  agentAccounts,
  agentRunBranches,
  agentRunEvents,
  agentRunPushes,
  agentRunRepositories,
  agentRuns,
  agentSettings,
  connections,
  integrations,
  repositories,
} = await import('../db/schema.ts')
const { actForRun } = await import('../connections/actor.ts')
const { githubPublishing } = await import('../connections/providers/github-publishing.ts')
const { githubActions } = await import('../connections/providers/github-actions.ts')
const { sealConnection, sealIntegration } = await import('../connections/credentials.ts')
const { limitsForTests } = await import('../rate-limit.ts')
const { lookAtRuns } = await import('../agents/worker.ts')

const secret = 'runner-secret-for-tests-0123456789'
const sha = (letter: string) => letter.repeat(40)
const urlOf = (name: string) => `https://code.test/${name}.git`
const cleanUrl = urlOf('acme/website')
const integrationId = randomUUID()
const repositoryId = randomUUID()
/** The other one, acme/api. */
const apiId = randomUUID()
const email = '11+ada@users.noreply.127.0.0.1'

let github: Awaited<ReturnType<typeof startPublishingHost>>
let world: FakeWorld
let server: ReturnType<typeof createRunnerServer>
let owner: Client
let ownerId: string
let ada: Client
let adaId: string
let ben: Client
let workspaceId: string
let connectionId: string
let accountId: string
const volumeId = randomUUID()

/** What the pretend agent does, by the text of the run. */
const steps = new Map<string, AgentStep[]>()
let works: WorkInput[] = []
let pushes: { request: RequestId; allowed: AllowedPush }[] = []
/** Every push that was really made. */
let made = 0
let answers: Answer[] = []
interface Hooks {
  /** Before a request to publish reaches the runner. If it throws, the runner never hears of it. */
  arriving?: () => Promise<void> | void
  /** After the runner is done and before the API hears of it. */
  leaving?: () => Promise<void> | void
  /** Before an answer reaches the runner. */
  answering?: () => Promise<void> | void
}
let hooks: Hooks = {}
/** Takes the place of the push. */
let instead: ((allowed: AllowedPush) => Promise<void> | void) | null = null

class Runner extends FakeRunner {
  override async startStage<S extends Stage>(id: RunId, stage: S, input: StageInput[S]) {
    if (stage === 'work') works.push(input as WorkInput)
    await super.startStage(id, stage, input)
  }

  override async publish(id: RunId, request: RequestId, allowed: AllowedPush): Promise<PublishResult> {
    await hooks.arriving?.()
    pushes.push({ request, allowed })
    // The stand-in host speaks plain http, which the runner rightly refuses.
    const result = await super.publish(id, request, { ...allowed, url: urlOf(allowed.repository) })
    await hooks.leaving?.()
    return result
  }

  override async answer(id: RunId, request: RequestId, answer: Answer) {
    await hooks.answering?.()
    answers.push(answer)
    await super.answer(id, request, answer)
  }
}

before(async () => {
  process.env.SPROUT_SECRET_KEY ??= randomBytes(32).toString('base64')
  github = await startPublishingHost()
  const first = await signUpOwner('Olga')
  // Whose issues the runs are for.
  await createTeam(first.client, 'Sprout', 'SPR')
  owner = first.client
  ownerId = first.session.user.id
  const members = [await signUpInvited(owner, 'Ada'), await signUpInvited(owner, 'Ben')]
  ;[ada, ben] = members.map(({ client }) => client)
  adaId = members[0].session.user.id
  workspaceId = first.session.workspace.id
  await db.insert(integrations).values({
    ...{ id: integrationId, provider: 'github', name: 'GitHub', baseUrl: github.baseUrl, allowPrivateNetwork: true },
    ...{ config: { clientId: app.id }, secrets: sealIntegration(integrationId, { clientSecret: app.secret }) },
  })
  const [installed] = await db.insert(connections).values({ integrationId, ownerType: 'workspace', workspaceId, method: 'app', name: 'acme' }).returning()
  const shown = { workspaceId, integrationId, connectionId: installed.id, private: false }
  await db.insert(repositories).values([
    { ...shown, id: repositoryId, hostId: '1', name: 'acme/website' },
    { ...shown, id: apiId, hostId: '2', name: 'acme/api' },
  ])
  await db.insert(agentSettings).values({ workspaceId, enabled: true })
  const [account] = await db.insert(agentAccounts).values({ userId: adaId, provider: 'claude', volumeId, status: 'connected' }).returning()
  accountId = account.id

  world = new FakeWorld({
    agent: (prompt) => steps.get(prompt) ?? [],
    async beforePush() {
      const { allowed } = pushes.at(-1)!
      if (instead) return instead(allowed)
      made++
      const { branches } = allowed.repository === 'acme/api' ? github.state.api : github.state
      for (const { name, commit } of allowed.branches) branches.set(name, commit)
    },
  })
  world.accounts.set(volumeId, { kind: 'fake', expiresAt: null })
  server = createRunnerServer(new Runner(world), secret)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.SPROUT_RUNNER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.SPROUT_RUNNER_SECRET = secret
})
after(async () => {
  github.stop()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await closeDatabase()
})

const connect = async (userId: string, accountId: string, name: string) => {
  const id = randomUUID()
  await db.insert(connections).values({
    ...{ id, integrationId, ownerType: 'personal', userId, method: 'oauth', name, accountId, accountName: name },
    secrets: sealConnection(id, { accessToken: personToken }),
  })
  return id
}
beforeEach(async () => {
  github.reset()
  hooks = {}
  instead = null
  ;[works, pushes, answers] = [[], [], []]
  made = 0
  limitsForTests.clear()
  for (const id of world.runs.keys()) await new FakeRunner(world).remove(id)
  await db.delete(agentRuns)
  await db.delete(connections).where(eq(connections.ownerType, 'personal'))
  connectionId = await connect(adaId, '11', 'ada')
  await connect(ownerId, '10', 'olga')
  await db.update(agentSettings).set({ allowWorkflowChanges: false })
  for (const name of ['acme/website', 'acme/api']) world.repositories.set(urlOf(name), new Map([['main', sha('a')]]))
})

type Part = { name?: string; commit: string; title?: string }
const nameOf = (run: { branchPrefix: string }, name = 'schema') => `${run.branchPrefix}/${name}`
let counter = 0

/** A run that has fetched and works from the next look on. Its agent asks for each of these, one after the other. */
async function startRun(asks: Part[][], last: AgentStep[] = [], visibility = 'public') {
  const id = randomUUID()
  const branchPrefix = `sprout/spr-${++counter}-k3f9ab`
  const input = `Work ${id}`
  const requests = asks.map((parts): AgentStep => ({
    do: 'ask',
    request: {
      kind: 'publish',
      repository: 'acme/website',
      branches: parts.map(({ name = 'schema', commit, title = 'A title' }) => ({ name: nameOf({ branchPrefix }, name), commit, title, description: 'What changed.' })),
    },
  }))
  steps.set(input, [...requests, ...last])
  const [run] = await db
    .insert(agentRuns)
    .values({ id, workspaceId, issueKey: 'SPR-1', starterId: adaId, connectionId, accountId, accountRevision: 0, input, branchPrefix, requestId: randomUUID(), state: 'preparing', startedAt: new Date() })
    .returning()
  await db.insert(agentRunRepositories).values({
    ...{ runId: id, repositoryId, integrationId, hostId: '1', name: 'acme/website', access: 'write', visibility },
    ...{ baseBranch: 'main', baseSha: sha('a') },
  })
  const branches = [{ name: 'main', commit: sha('a') }]
  await new FakeRunner(world).startStage(id, 'fetch', { repository: 'acme/website', url: cleanUrl, branches, token: 'token' })
  return run
}

const row = async (id: string) => (await db.select().from(agentRuns).where(eq(agentRuns.id, id)))[0]
const branchesOf = () => db.select().from(agentRunBranches).orderBy(asc(agentRunBranches.name))
const pushRows = async () =>
  (await db.select().from(agentRunPushes).orderBy(asc(agentRunPushes.createdAt), asc(agentRunPushes.branchName))).map(({ result, branchName }) => `${result} ${branchName.split('/').at(-1)}`)
const said = async (id: string) =>
  (await db.select().from(agentRunEvents).where(eq(agentRunEvents.runId, id)).orderBy(asc(agentRunEvents.sequence))).map(({ text }) => text)

/** As if the time until the next look, and that of any claim, had passed. */
async function lookNow(proven: readonly string[] | undefined = [github.baseUrl]) {
  await db.update(agentRuns).set({ dueAt: new Date(0) })
  await lookAtRuns(proven)
}
async function until(what: string, isSo: () => Promise<boolean> | boolean, proven?: readonly string[]) {
  for (let tries = 0; tries < 100; tries++) {
    if (await isSo()) return
    await lookNow(proven)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`Timed out waiting for ${what}: ${JSON.stringify(await db.select().from(agentRuns))}`)
}
const ends = async (id: string, state = 'done', proven?: readonly string[]) => {
  await until(`the run to be ${state}`, async () => (await row(id)).state === state, proven)
  return row(id)
}
/** Errors that a test causes on purpose are not to fill its output. */
async function quietly<T>(work: () => Promise<T>) {
  const { error } = console
  console.error = () => {}
  try {
    return await work()
  } finally {
    console.error = error
  }
}
/** Has the database change the run in the very moment that a push is saved as started, until `work` is over. */
async function onceStarted<T>(changes: string, work: () => Promise<T>) {
  await db.execute(sql.raw(`
    create or replace function test_once_started() returns trigger language plpgsql as $$
    begin update agent_runs set ${changes} where id = new.run_id; return new; end $$;
    create trigger test_once_started after insert on agent_run_pushes for each row when (new.result = 'started') execute function test_once_started();
  `))
  try {
    return await work()
  } finally {
    await db.execute(sql.raw('drop trigger test_once_started on agent_run_pushes; drop function test_once_started();'))
  }
}

describe('publishing from a run', () => {
  test('pushes, opens linked drafts, tells the agent, and updates them the next time', async () => {
    const run = await startRun([
      [{ commit: sha('b'), title: 'Add the schema' }, { name: 'api', commit: sha('c') }],
      [{ commit: sha('d'), title: 'Add the schema' }, { name: 'api', commit: sha('e'), title: 'Another' }],
    ])
    const { committerEmail } = await ends(run.id)
    assert.equal(committerEmail, email)
    assert.deepEqual(works[0].publish, { prefix: run.branchPrefix, committerEmail: email })
    const [schema, api] = [nameOf(run), nameOf(run, 'api')]
    assert.deepEqual(github.state.pulls.map(({ head, base, draft, title }) => [head, base, draft, title]), [
      [schema, 'main', true, 'Add the schema'],
      [api, schema, true, 'Another'],
    ])
    assert.equal(made, 2)
    const [, { allowed }] = pushes
    assert.deepEqual([allowed.committerEmail, allowed.startingCommit, allowed.startingBranch, allowed.allowWorkflowChanges], [email, sha('a'), 'main', false])
    assert.deepEqual(allowed.branches, [
      { name: schema, commit: sha('d'), expected: sha('b'), mayRewrite: true, above: [{ name: api, commit: sha('c'), base: sha('b') }] },
      { name: api, commit: sha('e'), expected: sha('c'), mayRewrite: true, above: [] },
    ])

    const [first, second] = await branchesOf()
    assert.deepEqual([first.name, first.pushedSha, first.pullRequestNumber, first.parentId], [api, sha('e'), 2, second.id])
    assert.deepEqual([second.name, second.pushedSha, second.pullRequestNumber, second.parentId], [schema, sha('d'), 1, null])
    assert.deepEqual(await pushRows(), ['done api', 'done schema', 'done api', 'done schema'])
    const log = await said(run.id)
    assert.match(log[0], /^Pushed\.\n.+pull request #1, a draft was opened/)
    assert.match(log[1], /pull request #2, its text or target was updated/)

    // Only the narrow token was handed out, it was cancelled, and it is nowhere in the records.
    const tokens = pushes.map(({ allowed: { token } }) => token)
    assert.ok(!tokens.includes(personToken))
    assert.deepEqual(github.state.cancelled, tokens)
    const records = JSON.stringify([await db.select().from(agentRuns), await db.select().from(agentRunPushes), log])
    assert.ok(tokens.every((token) => !records.includes(token)))
    assert.deepEqual([...new Set(github.writes().map(({ method, path }) => `${method} ${path.replace(/\d+$/, 'n')}`))], [
      'POST /api/v3/repos/acme/website/pulls',
      'PATCH /api/v3/repos/acme/website/pulls/n',
    ])
  })

  test('is not offered where the repository is not public, and asking gets a no', async () => {
    // Private from the start, and made private while the agent worked.
    for (const visibility of ['private', 'internal', 'unknown', 'public']) {
      ;[works, answers] = [[], []]
      Object.assign(github.state.repo, { private: true, visibility: 'private' })
      const run = await startRun([[{ commit: sha('b') }]], [], visibility)
      await ends(run.id)
      assert.equal(works[0].publish !== undefined, visibility === 'public', visibility)
      assert.match(answers[0].message, /only to public repositories/)
      assert.deepEqual([pushes, github.writes()], [[], []])
      const { body } = await ada.get(`/agents/runs/${run.id}/log?after=0`)
      assert.deepEqual([body.pushes[0].result, body.pushes[0].reason], ['refused', answers[0].message])
      await db.delete(agentRuns)
    }
  })

  test('tells the starter on the page of the run why there is no pull request', async () => {
    github.state.openingFails = { status: 403, body: {} }
    const run = await startRun([[{ commit: sha('b') }]])
    await ends(run.id)
    assert.match((await ada.get(`/agents/runs/${run.id}`)).body.warnings.join(), /was pushed, but got no pull request.+"Pull requests: read and write"/)
  })

  test('is switched off for other code hosts: the agent is not offered it, and asking gets a no', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    await ends(run.id, 'done', [])
    assert.equal(works[0].publish, undefined)
    assert.equal((await row(run.id)).committerEmail, null)
    assert.match((await said(run.id))[0], /cannot publish to this code host yet/)
    assert.deepEqual([pushes, github.writes(), github.state.requests], [[], [], []])
    assert.deepEqual(await pushRows(), ['refused schema'])
    // That is also how it is without saying anything about it.
    const { provenHosts } = await import('../agents/provider-trial.ts')
    assert.deepEqual(provenHosts, ['https://github.com'])
  })

  test('says no to a repository that it was not started with, and to syncing', async () => {
    const run = await startRun([], [{ do: 'ask', request: { kind: 'open', repository: 'acme/api' } }, { do: 'ask', request: { kind: 'sync', repository: 'acme/website' } }])
    await ends(run.id)
    assert.deepEqual(answers.map(({ ok }) => ok), [false, false])
  })

  /** As if the agent had opened that one, too. */
  const alsoOpened = async (runId: string, changes: Partial<typeof agentRunRepositories.$inferInsert> = {}) => {
    await db.insert(agentRunRepositories).values({
      ...{ runId, repositoryId: apiId, integrationId, hostId: '2', name: 'acme/api', access: 'write', visibility: 'public' },
      ...{ baseBranch: 'main', baseSha: sha('a'), ...changes },
    })
  }
  /** The same branch in each of these, one after the other. */
  const inEach = (branchPrefix: string, ...names: string[]) =>
    names.map((repository, i): AgentStep => ({
      do: 'ask',
      request: { kind: 'publish', repository, branches: [{ name: nameOf({ branchPrefix }), commit: sha('bcdef'[i]), title: `For ${repository}`, description: 'What changed.' }] },
    }))
  const startInBoth = async (names: string[], changes?: Parameters<typeof alsoOpened>[1]) => {
    const run = await startRun([])
    steps.set(run.input, inEach(run.branchPrefix, ...names))
    await alsoOpened(run.id, changes)
    return run
  }

  test('publishes to each repository that it has opened, and keeps their branches apart', async () => {
    const run = await startInBoth(['acme/website', 'acme/api', 'acme/api'])
    await ends(run.id)
    assert.deepEqual(answers.map(({ ok }) => ok), [true, true, true])
    assert.deepEqual(pushes.map(({ allowed: { repository, branches: [{ expected, commit }] } }) => [repository, expected, commit]), [
      ['acme/website', null, sha('b')],
      ['acme/api', null, sha('c')],
      ['acme/api', sha('c'), sha('d')],
    ])
    assert.deepEqual([github.state.pulls, github.state.api.pulls].map((pulls) => pulls.map(({ title }) => title)), [['For acme/website'], ['For acme/api']])
    const saved = await db
      .select({ repository: agentRunRepositories.name, commit: agentRunBranches.pushedSha, number: agentRunBranches.pullRequestNumber })
      .from(agentRunBranches)
      .innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
      .orderBy(asc(agentRunRepositories.name))
    assert.deepEqual(saved, [
      { repository: 'acme/api', commit: sha('d'), number: 1 },
      { repository: 'acme/website', commit: sha('b'), number: 1 },
    ])
    const { body } = await ada.get(`/agents/runs/${run.id}/log?after=0`)
    assert.deepEqual(body.pushes.map(({ repository }: { repository: string }) => repository), ['acme/website', 'acme/api', 'acme/api'])
  })

  test('publishes nothing where its starter could only read, or what has not arrived', async () => {
    for (const [changes, why] of [
      [{ access: 'read' }, /could only read acme\/api/],
      [{ opening: 'fetching' }, /has not opened it/],
      [{ baseSha: null }, /has not opened it/],
    ] as const) {
      answers = []
      const run = await startInBoth(['acme/api'], changes)
      await ends(run.id)
      assert.equal(answers[0].ok, false)
      assert.match(answers[0].message, why)
      assert.deepEqual([pushes, github.writes()], [[], []])
      await db.delete(agentRuns)
    }
  })

  test('a writable public repository cannot exceed its offer even when another may publish', async () => {
    const run = await startInBoth(['acme/api', 'acme/website'])
    // The opened row alone would allow this. The original offer must still be checked.
    const offered = [
      { id: apiId, name: 'acme/api', canWrite: true, canPublish: false },
      { id: repositoryId, name: 'acme/website', canWrite: true, canPublish: true },
    ]
    await db.update(agentRuns).set({ offered }).where(eq(agentRuns.id, run.id))
    await ends(run.id)
    assert.match(answers[0].message, /not authorized to publish to acme\/api/)
    assert.deepEqual(pushes.map(({ allowed }) => allowed.repository), ['acme/website'])
  })

  test('once a private one was opened nothing goes to a public one, unless an owner allows that', async () => {
    const run = await startInBoth(['acme/website', 'acme/website', 'acme/website'])
    await until('the first', () => answers.length === 1)
    // As opening does. What was published before stays.
    await db.update(agentRunRepositories).set({ visibility: 'private' }).where(eq(agentRunRepositories.repositoryId, apiId))
    await db.update(agentRuns).set({ openedPrivateAt: new Date() }).where(eq(agentRuns.id, run.id))
    await until('the second', () => answers.length === 2)
    await db.update(agentSettings).set({ allowPrivateToPublic: true })
    await ends(run.id)
    await db.update(agentSettings).set({ allowPrivateToPublic: false })
    assert.deepEqual(answers.map(({ ok }) => ok), [true, false, true])
    assert.match(answers[1].message, /is public/)
    assert.deepEqual(pushes.map(({ allowed }) => allowed.branches[0].commit), [sha('b'), sha('d')])
  })

  test('a push in one repository of which nobody knows how it ended holds up the others', async () => {
    const run = await startInBoth(['acme/api', 'acme/website'])
    instead = ({ branches: [{ name, commit }] }) => {
      github.state.api.branches.set(name, commit)
      throw new Error('Lost.')
    }
    await until('both answers', () => answers.length === 2)
    assert.ok(answers.every(({ ok, message }) => !ok && message.includes('A person has to look')))
    const { body } = await ada.get(`/agents/runs/${run.id}/unclear-push`)
    assert.deepEqual([body.repository, body.branches.map(({ now }: { now: string }) => now)], ['acme/api', [sha('b')]])
    assert.equal((await ada.post(`/agents/runs/${run.id}/unclear-push`, { id: body.id, isOurs: true, branches: [{ name: nameOf(run), commit: sha('b') }] })).status, 200)
    const [branch, ...others] = await db.select({ repositoryId: agentRunRepositories.repositoryId }).from(agentRunBranches).innerJoin(agentRunRepositories, eq(agentRunRepositories.id, agentRunBranches.runRepositoryId))
    assert.deepEqual([branch.repositoryId, others], [apiId, []])
  })

  test('a frozen pull request and a branch that someone moved are refused, saved and told', async () => {
    const run = await startRun([[{ commit: sha('b') }], [{ commit: sha('c') }], [{ commit: sha('d') }]])
    await until('the first', () => answers.length === 1)
    github.state.pulls[0].draft = false
    await until('the second', () => answers.length === 2)
    github.state.pulls[0].draft = true
    github.state.branches.set(nameOf(run), sha('f'))
    await ends(run.id)
    const log = await said(run.id)
    assert.match(log[1], /#1 is no longer a draft/)
    assert.match(log[2], /Someone else has changed.+Sync first/)
    assert.equal(made, 1)
    assert.deepEqual(await pushRows(), ['done schema', 'refused schema', 'refused schema'])
    const [branch] = await branchesOf()
    assert.deepEqual([branch.pushedSha, branch.changedByOthers], [sha('b'), true])
  })

  test('uses the settings as they are at that moment', async () => {
    const run = await startRun([[{ commit: sha('b') }], [{ commit: sha('c') }]])
    await until('the first', () => answers.length === 1)
    await db.update(agentSettings).set({ allowWorkflowChanges: true })
    await ends(run.id)
    assert.deepEqual(pushes.map(({ allowed }) => allowed.allowWorkflowChanges), [false, true])
  })

  test('an account that is gone, or belongs to someone else by now, publishes nothing', async () => {
    for (const change of ['gone', 'moved']) {
      await db.delete(agentRuns)
      const run = await startRun([[{ commit: sha('b') }]])
      hooks = {}
      await lookNow()
      if (change === 'gone') await db.delete(connections).where(eq(connections.id, connectionId))
      else await db.update(connections).set({ userId: ownerId }).where(eq(connections.id, connectionId))
      await ends(run.id)
      assert.match((await said(run.id)).at(-1)!, /no longer/, change)
      assert.deepEqual([made, github.writes()], [0, []], change)
      if (change === 'gone') connectionId = await connect(adaId, '11', 'ada')
    }
  })
})

describe('when something goes away in the middle', () => {
  test('a push whose answer was lost is asked about, and not made again', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.leaving = () => {
      hooks = {}
      server.closeAllConnections()
    }
    await quietly(() => ends(run.id))
    assert.deepEqual([made, pushes.length, github.state.pulls.length], [1, 1, 1])
    assert.deepEqual(await pushRows(), ['done schema'])
    assert.match((await said(run.id))[0], /#1, a draft was opened/)
    assert.deepEqual((await row(run.id)).warnings, [])
  })

  test('a push that never reached the runner is decided on anew', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.arriving = () => {
      hooks = {}
      server.closeAllConnections()
      // By the time it is asked again, this holds.
      github.state.repo.push = false
      throw new Error('This never arrived.')
    }
    await quietly(() => ends(run.id))
    assert.deepEqual([made, pushes.length], [0, 0])
    assert.deepEqual(await pushRows(), ['failed schema', 'refused schema'])
    assert.match((await said(run.id))[0], /cannot change acme\/website/)
  })

  test('an answer that was lost is given again, without pushing or opening anything twice', async () => {
    const run = await startRun([[{ commit: sha('b') }], [{ name: '-x', commit: sha('c') }], [{ commit: sha('c') }]])
    let lost = 0
    hooks.answering = () => {
      if (lost++ % 2 === 0) throw new Error('This answer is lost.')
    }
    await quietly(() => ends(run.id))
    assert.ok(lost >= 4)
    assert.deepEqual([made, pushes.length, github.state.pulls.length], [2, 2, 1])
    assert.deepEqual(await pushRows(), ['done schema', 'done schema'])
  })

  test('a draft that was opened although its number was never saved is found again', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    // GitHub opens it, and then cannot be reached for a while.
    github.state.before = (method) => {
      if (method === 'POST' && github.state.pulls.length > 0) github.state.fails = (_method, path) => path.includes('/pulls') || path === '/api/graphql'
    }
    github.state.loseOpening = true
    hooks.answering = () => {
      hooks = {}
      github.state.before = null
      github.state.fails = null
      github.state.loseOpening = false
      throw new Error('This answer is lost.')
    }
    await quietly(() => ends(run.id))
    assert.deepEqual([made, github.state.pulls.length], [1, 1])
    assert.equal((await branchesOf())[0].pullRequestNumber, 1)
  })

  test('two instances that look at the same run push once', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const arrived = new Promise<void>((resolve) => {
      hooks.leaving = () => {
        hooks = {}
        resolve()
        return held
      }
    })
    await lookNow()
    const slow = until('the end', async () => (await row(run.id)).state === 'done')
    await arrived
    // The first one hangs, its claim runs out, and another goes on.
    await until('the answer', () => answers.length === 1)
    release()
    await slow
    assert.deepEqual([made, pushes.length, github.state.pulls.length, answers.length], [1, 1, 1, 1])
    assert.deepEqual(await pushRows(), ['done schema'])
  })

  test('an instance that lost the run after saving that it starts a push does not send it', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    await onceStarted('claim_id = gen_random_uuid()', () => until('the start', async () => (await pushRows()).length > 0))
    assert.deepEqual([await pushRows(), pushes.length, made], [['started schema'], 0, 0])
    // The next one finds that it was never begun, and decides anew.
    await ends(run.id)
    assert.deepEqual([await pushRows(), pushes.length, made], [['failed schema', 'done schema'], 1, 1])
    assert.equal(github.state.pulls.length, 1)
  })

  test('a push that reaches the runner only after another instance took over is not made twice', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const sent = new Promise<void>((resolve) => {
      hooks.arriving = () => {
        hooks = {}
        resolve()
        return held
      }
    })
    const slow = until('the end', async () => (await row(run.id)).state === 'done')
    await sent
    await until('the answer', () => answers.length === 1)
    assert.deepEqual([await pushRows(), made], [['failed schema', 'done schema'], 1])
    release()
    await slow
    assert.deepEqual([await pushRows(), made, github.state.pulls.length, answers.length], [['failed schema', 'done schema'], 1, 1, 1])
    assert.deepEqual((await row(run.id)).warnings, [])
  })

  test('what is left of an earlier push writes nothing to a host that is no longer on the list', async () => {
    for (const left of ['open', 'edit']) {
      github.reset()
      await db.delete(agentRuns)
      ;[answers, pushes] = [[], []]
      const run = await startRun([[{ commit: sha('b') }]])
      // The first time, no draft can be opened, or it is opened and then someone changes its title.
      if (left === 'open') hooks.leaving = () => void (github.state.fails = (_method, path) => path === '/api/graphql')
      hooks.answering = () => {
        hooks = {}
        throw new Error('This answer is lost.')
      }
      await quietly(() => until('the push', async () => (await pushRows()).includes('done schema')))
      github.state.fails = null
      assert.equal(github.state.pulls.length, left === 'open' ? 0 : 1, left)
      if (left === 'edit') github.state.pulls[0].title = 'Another'
      const asked = github.state.requests.length
      await ends(run.id, 'done', [])
      assert.equal(github.state.requests.length, asked, left)
      assert.deepEqual(answers.map(({ ok }) => ok), [true], left)
      assert.match(answers[0].message, /^Pushed, but the pull requests could not be opened or updated\. .+cannot publish to this code host yet/, left)
      assert.deepEqual(await pushRows(), ['done schema'], left)
    }
  })
})

describe('stopping', () => {
  test('a push under way still finishes and is saved, the starter is told, and nothing follows', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.leaving = async () => {
      hooks = {}
      assert.equal((await owner.post(`/agents/runs/${run.id}/stop`)).status, 200)
    }
    await ends(run.id, 'stopped')
    assert.equal((await branchesOf())[0].pushedSha, sha('b'))
    assert.deepEqual([made, github.writes()], [1, []])
    const shown = (await ada.get(`/agents/runs/${run.id}`)).body
    assert.match(shown.warnings.join(), /already under way when the run was stopped, and it arrived/)
    assert.equal(shown.hasUnclearPush, false)
    // Only for the starter: warnings name branches.
    assert.deepEqual((await owner.get(`/agents/runs/${run.id}`)).body.warnings, [])
  })

  test('a push whose answer was lost before the stop is still found out about', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.leaving = async () => {
      hooks = {}
      await owner.post(`/agents/runs/${run.id}/stop`)
      server.closeAllConnections()
    }
    await quietly(() => ends(run.id, 'stopped'))
    assert.deepEqual(await pushRows(), ['done schema'])
    assert.equal((await branchesOf())[0].pushedSha, sha('b'))
    assert.match((await row(run.id)).warnings.join(), /it arrived/)
  })

  test('nothing is pushed once the stop was saved', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    // At a question to GitHub before the push, which is only answered once the stop is saved.
    github.state.before = async (_method, path) => {
      if (path !== '/api/graphql') return
      github.state.before = null
      assert.equal((await owner.post(`/agents/runs/${run.id}/stop`)).status, 200)
    }
    await ends(run.id, 'stopped')
    assert.deepEqual([made, pushes.length], [0, 0])
    assert.deepEqual(await branchesOf(), [])
  })

  test('a stop that is saved right after the push was announced still keeps it from being sent', async () => {
    const run = await startRun([[{ commit: sha('b') }]], [{ do: 'hang' }])
    // The runner is not told, so that only the API can be what refuses.
    await onceStarted('stop_requested_at = now(), push_until = now()', () => ends(run.id, 'stopped'))
    assert.deepEqual([made, pushes.length], [0, 0])
    assert.deepEqual([await pushRows(), await branchesOf()], [['refused schema'], []])
  })

  test('a push that is on its way when the runner hears of the stop is refused there', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.arriving = async () => {
      hooks = {}
      assert.equal((await owner.post(`/agents/runs/${run.id}/stop`)).status, 200)
      // The API does not wait for the runner when it stops a run.
      while (!world.stopped.has(run.id)) await new Promise((resolve) => setTimeout(resolve, 1))
    }
    await ends(run.id, 'stopped')
    assert.deepEqual([made, pushes.length], [0, 1])
    assert.deepEqual([await pushRows(), await branchesOf()], [['refused schema'], []])
  })
})

describe('a push of which nobody knows how it ended', () => {
  /** The first push gets lost after it has moved the branch, or not. What follows is ordinary. */
  async function loseFirst(moves: boolean, then: Part[][], last: AgentStep[] = [{ do: 'hang' }]) {
    instead = ({ branches }) => {
      instead = null
      if (moves) for (const { name, commit } of branches) github.state.branches.set(name, commit)
      throw new Error('The connection was lost.')
    }
    const run = await startRun([[{ commit: sha('b') }], ...then], last)
    await until('the first answer', () => answers.length >= 1)
    return run
  }
  const show = (who: Client, id: string) => who.get(`/agents/runs/${id}/unclear-push`)
  const settle = (who: Client, id: string, body: object) => who.post(`/agents/runs/${id}/unclear-push`, body)

  test('can be tried again if no branch has moved', async () => {
    const run = await loseFirst(false, [[{ commit: sha('b') }]], [])
    await ends(run.id)
    assert.match((await said(run.id))[0], /no branch has moved\. Try again/)
    assert.deepEqual([made, github.state.pulls.length], [1, 1])
    assert.equal((await ada.get(`/agents/runs/${run.id}`)).body.hasUnclearPush, false)
    assert.equal((await show(ada, run.id)).body.error.code, 'nothing_unclear')
  })

  test('blocks the run until a person confirms the branches, which are then only added to', async () => {
    const run = await loseFirst(true, [[{ commit: sha('c') }]])
    await until('the second answer', () => answers.length === 2)
    assert.ok(answers.every(({ ok, message }) => !ok && message.includes('A person has to look')))
    assert.deepEqual([made, github.writes()], [0, []])
    const branch = nameOf(run)
    const seen = (await ada.get(`/agents/runs/${run.id}`)).body
    assert.equal(seen.hasUnclearPush, true)
    assert.match(seen.warnings.join(), /A person has to look/)

    // Not for others, who are not even told.
    assert.equal((await ben.get(`/agents/runs/${run.id}`)).body.hasUnclearPush, false)
    assert.deepEqual([(await show(ben, run.id)).status, (await settle(ben, run.id, { id: randomUUID(), isOurs: true, branches: [{ name: 'x', commit: null }] })).status], [403, 403])
    const { body } = await show(ada, run.id)
    assert.deepEqual([body.repository, body.canSettle, body.branches], ['acme/website', true, [{ name: branch, before: null, pushed: sha('b'), now: sha('b') }]])

    // Someone moves it after it was shown.
    const answer = (now: string | null, isOurs = true, id = body.id) => settle(ada, run.id, { id, isOurs, branches: [{ name: branch, commit: now }] })
    github.state.branches.set(branch, sha('f'))
    assert.equal((await answer(sha('b'))).body.error.code, 'branches_changed')
    assert.equal((await answer(sha('f'), true, randomUUID())).body.error.code, 'branches_changed')
    github.state.branches.delete(branch)
    assert.equal((await answer(null)).body.error.code, 'no_such_branch')
    github.state.branches.set(branch, sha('b'))
    github.state.repo.push = false
    assert.equal((await answer(sha('b'))).body.error.code, 'read_only')
    github.state.repo.push = true
    assert.deepEqual(await pushRows(), ['unknown schema', 'refused schema'])

    const settled = await Promise.all([answer(sha('b')), answer(sha('b'))])
    assert.equal(settled.filter(({ status }) => status === 200).length, 1)
    assert.equal((await ada.get(`/agents/runs/${run.id}`)).body.hasUnclearPush, false)
    const [saved] = await branchesOf()
    assert.deepEqual([saved.name, saved.pushedSha, saved.changedByOthers], [branch, sha('b'), true])
    const [push] = await db.select().from(agentRunPushes).orderBy(asc(agentRunPushes.createdAt))
    assert.deepEqual([push.result, push.settledById], ['done', adaId])
    assert.ok(push.settledAt)
  })

  test('afterwards the run goes on from there', async () => {
    const run = await loseFirst(true, [[{ commit: sha('c') }]], [])
    const { body } = await show(owner, run.id)
    // The worker has not looked at the second request yet.
    assert.equal(answers.length, 1)
    assert.equal((await settle(owner, run.id, { id: body.id, isOurs: true, branches: body.branches.map(({ name, now }: { name: string; now: string }) => ({ name, commit: now })) })).status, 200)
    await ends(run.id)
    const [branch] = pushes.at(-1)!.allowed.branches
    assert.deepEqual([branch.expected, branch.mayRewrite], [sha('b'), false])
  })

  test('branches that are not from the run are not taken over', async () => {
    const run = await loseFirst(true, [[{ commit: sha('c') }], [{ name: 'another', commit: sha('c') }]], [])
    const { body } = await show(ada, run.id)
    const [{ name, now }] = body.branches
    assert.equal((await settle(ada, run.id, { id: body.id, isOurs: false, branches: [{ name, commit: now }] })).status, 200)
    assert.deepEqual([await branchesOf(), await pushRows()], [[], ['failed schema']])
    assert.equal((await settle(ada, run.id, { id: body.id, isOurs: false, branches: [{ name, commit: now }] })).body.error.code, 'nothing_unclear')
    // The same name again is refused, and another one is fine.
    await until('the second answer', () => answers.length === 2)
    assert.match(answers[1].message, /already exists, and this run did not create it/)
    await ends(run.id)
    assert.deepEqual([made, (await branchesOf()).map((one) => one.name)], [1, [nameOf(run, 'another')]])
  })

  test('is unknown for good if the runner loses the run, and can still be settled', async () => {
    const run = await startRun([[{ commit: sha('b') }]])
    hooks.leaving = async () => {
      hooks = {}
      await new FakeRunner(world).remove(run.id)
      server.closeAllConnections()
    }
    const ended = await quietly(() => ends(run.id, 'failed'))
    assert.match(ended.endReason!, /no longer knows/)
    assert.deepEqual(await pushRows(), ['unknown schema'])
    assert.equal((await ada.get(`/agents/runs/${run.id}`)).body.hasUnclearPush, true)
    assert.equal((await show(ada, run.id)).body.branches[0].now, sha('b'))

    // The starter hears of it, until it is settled.
    const news = async () => (await ada.get('/notifications?include=agents')).body.find((item: any) => item.run?.id === run.id)
    assert.deepEqual([(await news()).event, (await news()).run.hasUnclearPush], ['needs_you', true])
    const { body } = await show(ada, run.id)
    await settle(ada, run.id, { id: body.id, isOurs: false, branches: body.branches.map(({ name, now }: any) => ({ name, commit: now })) })
    assert.equal((await news()).event, 'failed')
    assert.deepEqual((await ada.get(`/agents/runs/${run.id}`)).body.warnings, [])
  })

  test('can be settled before the agent has its answer, which then goes by what the person said', async () => {
    for (const isOurs of [true, false]) {
      github.reset()
      await db.delete(agentRuns)
      ;[answers, pushes] = [[], []]
      instead = ({ branches }) => {
        instead = null
        for (const { name, commit } of branches) github.state.branches.set(name, commit)
        throw new Error('The connection was lost.')
      }
      hooks.answering = () => {
        hooks = {}
        throw new Error('This answer is lost.')
      }
      const run = await startRun([[{ commit: sha('b') }]])
      await quietly(() => until('the unclear push', async () => (await pushRows()).includes('unknown schema')))
      assert.equal(answers.length, 0)
      const { body } = await show(ada, run.id)
      const [{ name, now }] = body.branches
      assert.equal((await settle(ada, run.id, { id: body.id, isOurs, branches: [{ name, commit: now }] })).status, 200)
      await ends(run.id)
      assert.deepEqual([made, pushes.length, answers.length, answers[0].ok], [0, 1, 1, isOurs])
      assert.equal(github.state.pulls.length, isOurs ? 1 : 0)
      assert.deepEqual(await pushRows(), isOurs ? ['done schema'] : ['failed schema', 'refused schema'])
      if (!isOurs) assert.match(answers[0].message, /already exists, and this run did not create it/)
    }
  })
})

describe('acting for a run', () => {
  const pulls = () => `${github.baseUrl}/api/v3/repos/acme/website/pulls`
  const json = { title: 'x', body: 'x', head: 'x', base: 'main' }

  test('can open and edit drafts in its repository, and change nothing else', async () => {
    const run = await startRun([])
    await actForRun(run.id, 'acme/website', async (actor, _loaded, repo) => {
      const refused: [string, Parameters<typeof actor.request>[1]][] = [
        [pulls(), { method: 'POST', json: { ...json, draft: false } }],
        [pulls(), { method: 'POST', json }],
        [pulls().replace('website', 'api'), { method: 'POST', json: { ...json, draft: true } }],
        [`${pulls()}/1`, { method: 'PATCH', json: { state: 'closed' } }],
        [`${pulls()}/1/merge`, { method: 'PUT', json: {} }],
        [`${pulls()}/1/reviews`, { method: 'POST', json: { event: 'APPROVE' } }],
        [`${pulls()}/../merges`, { method: 'PATCH', json: { title: 'x' } }],
        [`${github.baseUrl}/api/graphql`, { method: 'POST', json: { query: 'mutation { x }' } }],
        [`${github.baseUrl}/api/v3/repos/acme/website/git/refs/heads/main`, { method: 'PATCH', json: { sha: sha('b') } }],
      ]
      for (const [address, options] of refused) await assert.rejects(actor.request(address, options), /may not do this/, `${options!.method} ${address}`)
      // What a person at their browser uses does not work with it either.
      await assert.rejects(githubActions.act(actor, repo, 1, { kind: 'comment', body: 'x' }, sha('b')), /may not do this/)
      assert.deepEqual(github.writes(), [])

      github.state.branches.set('x', sha('b'))
      const number = await githubPublishing.openDraft(actor, repo, { title: 'x', description: 'x', source: 'x', target: 'main' })
      await githubPublishing.edit(actor, repo, number, { title: 'y' })
      assert.deepEqual([github.state.pulls[0].title, github.state.pulls[0].draft], ['y', true])
    })
  })

  test('decides by itself what only reads, whatever the caller says', async () => {
    const run = await startRun([])
    await actForRun(run.id, 'acme/website', async (actor, _loaded, repo) => {
      const api = `${github.baseUrl}/api/v3`
      const site = `${api}/repos/acme/website`
      const graphql = `${github.baseUrl}/api/graphql`
      // The two questions that are allowed, as they are really sent.
      github.state.branches.set('x', sha('b'))
      await githubPublishing.repository(actor, repo)
      assert.equal(await githubPublishing.branchCommit(actor, repo, 'x'), sha('b'))
      github.state.branches.set(`${run.branchPrefix}/x`, sha('b'))
      github.state.protectedBranches = ['x']
      assert.deepEqual([await githubPublishing.isProtected(actor, repo, 'x'), await githubPublishing.isProtected(actor, repo, `${run.branchPrefix}/x`)], [true, false])
      await githubPublishing.pullsFrom(actor, repo, 'x')
      await githubPublishing.pullsInto(actor, repo, 'x')
      const { query, variables } = github.state.requests.at(-1)!.body
      assert.equal(actor.hasWritten, false)

      const sent = github.state.requests.length
      const refused: [string, Parameters<typeof actor.request>[1]][] = [
        [graphql, { method: 'POST', isRead: true, json: { query: 'mutation { mergePullRequest(input: {}) { clientMutationId } }' } }],
        [graphql, { method: 'POST', isRead: true, json: { query: `${query} mutation x { x }`, variables } }],
        [graphql, { method: 'POST', isRead: true, json: { query, variables, operationName: 'x' } }],
        [graphql, { method: 'POST', isRead: true, json: { query, variables: { ...variables, name: 'api' } } }],
        [`${pulls()}/1/merge`, { method: 'PUT', isRead: true, json: {} }],
        [`${pulls()}/1`, { method: 'PATCH', isRead: true, json: { state: 'closed' } }],
        [`${site}/git/refs/heads/x`, { method: 'DELETE', isRead: true }],
        [pulls(), { method: 'POST', json: { ...json, draft: true }, headers: { 'X-HTTP-Method-Override': 'PUT' } }],
        // Reading is limited to the repository and its branches, too.
        [`${api}/user`, {}],
        [`${api}/repos/acme/api`, {}],
        [`${site}/git/ref/heads/../../../api`, {}],
        [`${site}/git/ref/heads/%2e%2e/%2e%2e/%2e%2e/contents`, {}],
        [`${site}/git/ref/heads/x?y`, {}],
        [`${site}/branches`, {}],
        [`${site}/branches/`, {}],
        [`${site}/branches/..`, {}],
        [`${site}/branches/%2e%2e`, {}],
        [`${site}/branches/x/protection`, {}],
        [`${site}/branches/x?y`, {}],
        [`${site}/branches/x/protection`, { method: 'DELETE', isRead: true }],
        [`${site}/branches/x/rename`, { method: 'POST', isRead: true, json: { new_name: 'y' } }],
        [site, { headers: { 'X-HTTP-Method-Override': 'DELETE' } }],
      ]
      for (const [address, options] of refused) {
        await assert.rejects(actor.request(address, options), /may not do this/, `${options!.method ?? 'GET'} ${address} ${JSON.stringify(options)}`)
      }
      assert.equal(github.state.requests.length, sent)

      // One that is allowed still counts as a change, with all that follows from it.
      github.state.loseOpening = true
      await assert.rejects(actor.request(pulls(), { method: 'POST', isRead: true, json: { ...json, draft: true } }), { outcomeUnknown: true })
      assert.equal(actor.hasWritten, true)
      await db.update(agentRuns).set({ stopRequestedAt: new Date() }).where(eq(agentRuns.id, run.id))
      await assert.rejects(actor.request(`${pulls()}/1`, { method: 'PATCH', isRead: true, json: { title: 'z' } }), { code: 'run_ended' })
    })
  })

  test('ends with the run, also for one that is already at work', async () => {
    const run = await startRun([])
    await actForRun(run.id, 'acme/website', async (actor, _loaded, repo) => {
      await db.update(agentRuns).set({ stopRequestedAt: new Date() }).where(eq(agentRuns.id, run.id))
      await assert.rejects(githubPublishing.openDraft(actor, repo, { title: 'x', description: 'x', source: 'x', target: 'main' }), { code: 'run_ended' })
    })
    for (const change of [{ stopRequestedAt: new Date() }, { state: 'done' as const }, { state: 'queued' as const }, { pushUntil: new Date(0) }]) {
      await db.update(agentRuns).set({ stopRequestedAt: null, state: 'working', pushUntil: null, ...change }).where(eq(agentRuns.id, run.id))
      await assert.rejects(actForRun(run.id, 'acme/website', async () => assert.fail('used')), { code: 'run_ended' }, JSON.stringify(change))
    }
    assert.deepEqual(github.writes(), [])
  })
})
