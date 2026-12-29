/** A run's log: reading what is new, forgetting it once it may not be read, and putting it in order. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': `${root}src` } },
})
after(() => vite.close())
const { askAgainIn, readRunLog, withRun } = await vite.ssrLoadModule('/src/lib/api/agents.ts')
const { isChosen, whatIsSent } = await vite.ssrLoadModule('/src/components/agents/follow-up.ts')
const { doingNow, followUpOutcome, isStillAbout, pullName, reasonText, summaryOf, timelineOf } = await vite.ssrLoadModule('/src/components/agents/runs.ts')
const { describeRun, describeRunEnd, runTitle } = await vite.ssrLoadModule('/src/components/inbox/notifications.ts')

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString()
const said = (sequence: number, text = `${sequence}`) => ({ sequence, at: at(sequence), kind: 'message', text })
const page = (events: object[], more = {}) => ({ hidden: null, hasMore: false, isOver: false, events, pushes: [], branches: [], startedFrom: [], ...more })
const run = (state: string, more = {}) => ({
  state, isStopping: false, canOpen: 0, repositories: [], createdAt: at(0), startedAt: at(0), endedAt: state === 'working' ? null : at(59), ...more,
})

test('reads only what is new, and all of it', async () => {
  const asked: number[] = []
  const answers = [page([said(3)], { hasMore: true }), page([said(4)], { isOver: true })]
  const log = await readRunLog('one', page([said(1), said(2)]), async (_id: string, from: number) => (asked.push(from), answers.shift()))
  assert.deepEqual(asked, [2, 3])
  assert.deepEqual(log.events.map(({ sequence }: { sequence: number }) => sequence), [1, 2, 3, 4])
  assert.equal(log.isOver, true)
})

test('someone who may no longer read it keeps nothing, and later starts from the beginning', async () => {
  const hidden = { hidden: { reason: 'no_access', message: 'No.' } }
  assert.deepEqual(await readRunLog('one', page([said(1)]), async () => hidden), hidden)
  const asked: number[] = []
  await readRunLog('one', hidden, async (_id: string, from: number) => (asked.push(from), page([])))
  assert.deepEqual(asked, [0])
})

test('puts pushes and pull requests between what the agent said, with its last words apart once it is done', () => {
  const push = { id: 'p', result: 'done', reason: null, repository: 'a/b', at: at(2), branches: [] }
  const pull = { id: 'q', number: 7, title: '', state: 'draft', checksState: 'none', openedAt: at(3) }
  const log = page([said(1), said(4, 'The end.')], { pushes: [push], startedFrom: [{ repository: 'a/b', branch: 'main', commit: 'abcdef0123', at: null }] })
  const repositories = [{ id: 'r', name: 'a/b', isPrivate: true, pullRequests: [pull] }]
  const kinds = (one: object) => timelineOf(one, log).map(({ kind }: { kind: string }) => kind)

  assert.equal(summaryOf(run('working'), log), null)
  assert.deepEqual(kinds(run('working', { repositories })), ['step', 'message', 'push', 'pull', 'message'])
  assert.equal(summaryOf(run('done'), log).text, 'The end.')
  assert.deepEqual(kinds(run('done', { repositories })), ['step', 'message', 'push', 'pull', 'step'])
  // What one that failed said last is no summary of its work.
  assert.equal(summaryOf(run('failed'), log), null)
  assert.equal(timelineOf(run('failed'), log).at(-1).text, 'Failed')
})

test('with several repositories each is opened when the agent asked, and pull requests are named in full', () => {
  const log = page([said(1), said(3)], { startedFrom: [{ repository: 'a/b', branch: 'main', commit: 'abcdef0123', at: at(2) }] })
  const several = run('working', { canOpen: 2 })
  assert.deepEqual(timelineOf(several, log).map(({ text }: { text: string }) => text), ['1', 'Opened a/b, main at abcdef0', '3'])
  assert.equal(pullName(several, 'a/b', { number: 7 }), 'a/b#7')
  assert.equal(pullName(run('working'), 'a/b', { number: 7 }), '#7')
})

test('shows when a limit resets in the time of whoever reads it', () => {
  const text = reasonText('Limit. It resets at 2026-01-01T10:00:00.000Z.')
  assert.match(text, /^Limit\. It resets at .+\.$/)
  assert.ok(!text.includes('T10:00'))
})

test('a question about stopping a run is never answered for another run or by another person', () => {
  const shown = run('working', { id: 'one', canManage: true })
  const target = { id: 'one', viewer: 'ada.team' }
  assert.equal(isStillAbout(target, shown, 'ada.team'), true)
  // A newer run took its place on the issue's page.
  assert.equal(isStillAbout(target, { ...shown, id: 'two' }, 'ada.team'), false)
  assert.equal(isStillAbout(target, shown, 'ben.team'), false)
  assert.equal(isStillAbout(target, shown, 'ada.other'), false)
  assert.equal(isStillAbout(target, undefined, 'ada.team'), false)
  assert.equal(isStillAbout(target, { ...shown, canManage: false }, 'ada.team'), false)
  assert.equal(isStillAbout(target, run('done', { id: 'one', canManage: true }), 'ada.team'), false)
})

test('an issue shows a run as soon as it is started, unless another one still goes on', () => {
  const issue = (shown: object | null) => ({ isOn: true, repositories: [], run: shown })
  const started = run('queued', { id: 'two', createdAt: at(5) })
  assert.equal(withRun(undefined, started), undefined)
  assert.equal(withRun(issue(null), started).run, started)
  assert.equal(withRun(issue(run('done', { id: 'one' })), started).run, started)
  assert.equal(withRun(issue(run('queued', { id: 'two', createdAt: at(5) })), started).run, started)
  assert.equal(withRun(issue(run('working', { id: 'one' })), started).run.id, 'one')
  // Such as an old one whose page someone has open.
  assert.equal(withRun(issue(run('done', { id: 'three', createdAt: at(9) })), started).run.id, 'three')
})

test('a run that goes on never stands still, also if changes do not arrive by themselves', () => {
  const next = (one: object | null | undefined, isLive: boolean, state = {}) => askAgainIn(one, { status: 'success', ...state }, isLive)
  for (const state of ['queued', 'preparing', 'working']) {
    assert.equal(next(run(state), true), false)
    assert.ok(next(run(state), false) > 0)
  }
  for (const isLive of [true, false]) {
    assert.equal(next(run('done'), isLive), false)
    assert.equal(next(null, isLive), false)
    assert.equal(next(undefined, isLive, { status: 'error' }), false)
    // The page says that Sprout keeps trying.
    assert.ok(next(run('done'), isLive, { status: 'error' }) > 0)
  }
})

test('says what it waits for until the agent works', () => {
  const said = [null, 'fetch', 'work'].map((stage) => doingNow({ state: 'preparing', stage, canOpen: 0 }))
  assert.equal(new Set(said).size, 3)
  assert.equal(said[1], 'Fetching the repository…')
  assert.equal(doingNow({ state: 'working', stage: null, canOpen: 0 }), 'Working…')
  // Nothing is fetched up front if it opens what it needs.
  for (const stage of [null, 'work']) assert.ok(!/repository/.test(doingNow({ state: 'preparing', stage, canOpen: 3 })))
})

test('a run that goes on with a pull request does not say that it opened it', () => {
  const pull = { id: 'q', number: 7, title: '', state: 'draft', checksState: 'none', openedAt: at(3) }
  const repositories = [{ id: 'r', name: 'a/b', isPrivate: false, pullRequests: [pull] }]
  const follows = { number: 7, runId: null }
  assert.ok(!timelineOf(run('done', { repositories, follows }), page([said(1)])).some(({ kind }: { kind: string }) => kind === 'pull'))

  const outcome = (state: string, pushes: object[] | null) => followUpOutcome({ state, follows }, pushes)
  const push = (result: string, reason: string | null = null) => ({ result, reason })
  assert.match(outcome('done', [push('refused', 'No.'), push('done')]), /^Added commits to pull request #7\./)
  assert.match(outcome('done', [push('refused', 'Someone has changed it.')]), /without adding anything to pull request #7\. .*Someone has changed it\./)
  assert.match(outcome('stopped', [push('done')]), /stay/)
  assert.match(outcome('failed', []), /had not added anything/)
  assert.match(outcome('stopped', [push('unknown')]), /may have arrived/)
  // Nothing is claimed to someone who may not read the log.
  assert.match(outcome('done', null), /Look there/)
})

test('an agent is sent back with what was chosen, and with what outsiders wrote only if someone wants it', () => {
  const part = (id: string | null, isOutsider = false) => ({ id, label: id, author: null, isOutsider, text: `Text ${id}` })
  const preview = { parts: [part(null), part('a'), part('b', true)], beforeNote: ' Note: ' }
  assert.deepEqual(whatIsSent(preview, {}, ''), { input: 'Text null\n\nText a', leftOut: ['b'], hasSomethingToDo: true })
  assert.deepEqual(whatIsSent(preview, { a: false, b: true }, 'Hi'), { input: 'Text null\n\nText b Note: Hi', leftOut: ['a'], hasSomethingToDo: true })
  assert.equal(whatIsSent(preview, { a: false }, '').hasSomethingToDo, false)
  assert.ok(isChosen(part(null, true), {}))
})

test('a review keeps what its agent said last in the log, because the review itself says it', () => {
  const log = page([said(1), said(2, '<review>{}</review>')])
  assert.equal(summaryOf(run('done', { kind: 'review' }), log), null)
  assert.equal(timelineOf(run('done', { kind: 'review' }), log).length, 3)
})

test('the inbox tells a review from work on an issue', () => {
  const entry = (more: object) => ({ event: 'finished', run: { kind: 'review', issueKey: '#12', verdict: null, endReason: null, hasUnclearPush: false, ...more } })
  assert.equal(runTitle(entry({})), 'Review of pull request #12')
  assert.equal(describeRun(entry({})), 'finished its review')
  assert.equal(describeRunEnd(entry({ verdict: 'changes_needed' })), 'Changes needed.')
  assert.equal(describeRun(entry({ kind: 'work' })), 'finished its work')
  assert.equal(describeRun({ ...entry({}), event: 'failed' }), 'could not finish')
})
