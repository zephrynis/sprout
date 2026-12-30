/** Keeping the copy up to date over a connection that comes and goes, with an API that restarts and is updated. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { createClock, everything, issue, openModules, promise, settle } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { createCopy } = await modules.load('sync/copy.ts')
const { createViews } = await modules.load('sync/views.ts')
const { createEngine } = await modules.load('sync/engine.ts')
const { ApiError, UnauthorizedError } = await modules.load('api/client.ts')

const SECOND = 1000
type Answer = object | Error | Promise<object>

/**
 * An engine with an API that answers what `on` says, which can be changed at any time. `log` is what was done, in
 * order: `bootstrap`, `changes 10`, `stream 10`, `close`.
 */
function open({ kept = null as object | null, isVisible = true, isOnline = true } = {}) {
  const clock = createClock()
  const log: string[] = []
  const written: any[] = []
  const confirmed: number[] = []
  const on = {
    changes: (since: { version: number }): Answer => ({ from: since.version, to: since.version }),
    bootstrap: (): Answer => everything({ issue: [issue('1')] }),
    loadAnew: () => false,
  }
  const tab = { isVisible, isOnline }
  const streams: { send: (name: string, data?: unknown) => void; fail: () => void; isOpen: boolean }[] = []
  const answer = async (made: Answer) => {
    const value = await made
    if (value instanceof Error) throw value
    return structuredClone(value)
  }
  let lost = 0
  let left = 0
  const copy = createCopy()
  const views = createViews(copy)
  const engine = createEngine(copy, { load: async () => kept, write: (applied: any) => written.push(applied), confirm: ({ version }: any) => confirmed.push(version), close: () => {} }, {
    readChanges: (since: any) => (log.push(`changes ${since.version}`), answer(on.changes(since))),
    readEverything: () => (log.push('bootstrap'), answer(on.bootstrap())),
    openStream: (since: any, { onEvent, onError }: any) => {
      log.push(`stream ${since.version}`)
      const stream = { isOpen: true, send: onEvent, fail: onError }
      streams.push(stream)
      return () => {
        if (stream.isOpen) log.push('close')
        stream.isOpen = false
      }
    },
    after: clock.after,
    now: clock.now,
    random: () => 1,
    isVisible: () => tab.isVisible,
    isOnline: () => tab.isOnline,
    seemsOffline: () => !tab.isOnline,
    loadAnew: () => (log.push('load anew'), on.loadAnew()),
    onLost: () => void lost++,
    onLeft: () => void left++,
    onApplied: () => {},
    onStatus: () => {},
  })
  return {
    clock, copy, engine, log, on, streams, tab, written, confirmed,
    lost: () => lost,
    left: () => left,
    stream: () => streams.at(-1)!,
    titles: () => views.issues().map(({ title }: any) => title),
    state: () => [engine.status().state, engine.status().isLive],
    /** What was done since this was last asked. */
    done: () => log.splice(0),
    async start() {
      void engine.start()
      await settle()
    },
    async look(change: Partial<typeof tab>) {
      Object.assign(tab, change)
      engine.look()
      await settle()
    },
  }
}
const kept = everything({ issue: [issue('1', { title: 'Saved' })] }, { version: 7 })
const change = (from: number, to: number, title = `Version ${to}`) => ({ from, to, rows: { issue: [issue('1', { title })] } })

describe('starting', () => {
  test('without a saved copy it reads everything, and has the rest sent', async () => {
    const tab = open()
    assert.deepEqual(tab.state(), ['loading', false])
    await tab.start()
    assert.deepEqual(tab.done(), ['bootstrap', 'stream 10'])
    assert.deepEqual([tab.state(), tab.titles()], [['ready', true], ['Issue 1']])
    tab.stream().send('change', change(10, 11))
    assert.deepEqual(tab.titles(), ['Version 11'])
    assert.deepEqual(tab.written.map(({ from, to }) => [from, to]), [[null, 10], [10, 11]])
  })

  test('a saved copy shows before the network answers, and then only what changed is read', async () => {
    const tab = open({ kept })
    const answer = promise<object>()
    tab.on.changes = () => answer.kept
    await tab.start()
    assert.deepEqual([tab.state(), tab.titles(), tab.done()], [['ready', false], ['Saved'], ['changes 7']])
    answer.keep(change(7, 9))
    await settle()
    assert.deepEqual([tab.state(), tab.titles(), tab.done()], [['ready', true], ['Version 9'], ['stream 9']])
  })

  test('what is not in a copy from earlier may still be there', async () => {
    const tab = open({ kept })
    const answer = promise<object>()
    tab.on.changes = () => answer.kept
    await tab.start()
    assert.equal(tab.engine.isBehind(), true)
    answer.keep(change(7, 9))
    await settle()
    assert.equal(tab.engine.isBehind(), false)
    await tab.look({ isVisible: false })
    tab.on.changes = () => new TypeError('Failed to fetch')
    await tab.look({ isVisible: true })
    assert.equal(tab.engine.isBehind(), true)
  })

  test('a tab that opens in the background shows what was saved and asks for nothing until it is looked at', async () => {
    const tab = open({ kept, isVisible: false })
    await tab.start()
    assert.deepEqual([tab.titles(), tab.done()], [['Saved'], []])
    await tab.look({ isVisible: true })
    assert.deepEqual(tab.done(), ['changes 7', 'stream 7'])
    assert.deepEqual(tab.confirmed, [7])
  })

  test('says that it failed, goes on trying, and can be told to try now', async () => {
    const tab = open()
    tab.on.bootstrap = () => new TypeError('Failed to fetch')
    await tab.start()
    assert.deepEqual(tab.state(), ['failed', false])
    assert.match(tab.engine.status().error.message, /cannot be reached/)
    await tab.clock.pass(3 * SECOND)
    assert.deepEqual(tab.done(), ['bootstrap', 'bootstrap', 'bootstrap'])
    tab.on.bootstrap = () => everything()
    tab.engine.retry()
    await settle()
    assert.deepEqual([tab.state(), tab.engine.status().error, tab.done()], [['ready', true], null, ['bootstrap', 'stream 10']])
  })
})

describe('the connection', () => {
  test('hidden, the stream is closed. Visible or online again, it asks first and then listens', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    await tab.look({ isVisible: false })
    assert.deepEqual(tab.done(), ['close'])
    await tab.clock.pass(600 * SECOND)
    assert.deepEqual([tab.done(), tab.clock.waiting()], [[], 0])
    tab.on.changes = () => change(10, 12)
    await tab.look({ isVisible: true })
    assert.deepEqual([tab.done(), tab.titles()], [['changes 10', 'stream 12'], ['Version 12']])

    await tab.look({ isOnline: false })
    assert.deepEqual([tab.done(), tab.state(), tab.engine.status().error.message], [['close'], ['ready', false], 'You are offline.'])
    tab.on.changes = ({ version }) => ({ from: version, to: version })
    await tab.look({ isOnline: true })
    assert.deepEqual([tab.done(), tab.state(), tab.engine.status().error], [['changes 12', 'stream 12'], ['ready', true], null])
  })

  test('a connection that was lost and came back while hidden is no error once the tab is looked at', async () => {
    const tab = open()
    await tab.start()
    await tab.look({ isVisible: false, isOnline: false })
    await tab.look({ isOnline: true })
    tab.on.changes = () => promise<object>().kept
    await tab.look({ isVisible: true })
    assert.equal(tab.engine.status().error, null)
  })

  test('after an error it asks why, and comes back after pauses that grow', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    const waited: number[] = []
    for (let i = 0; i < 7; i++) {
      const before = tab.clock.now()
      const count = tab.streams.length
      tab.stream().send('ping', { version: 10 })
      tab.stream().fail()
      while (tab.streams.length === count) await tab.clock.pass(SECOND / 2)
      waited.push((tab.clock.now() - before) / SECOND)
      assert.deepEqual(tab.done(), ['close', 'changes 10', 'stream 10'])
    }
    assert.deepEqual(waited, [1, 2, 4, 8, 16, 30, 30])
  })

  test('a stream that worked for a while makes up for earlier failures, one that ends right away does not', async () => {
    const tab = open()
    await tab.start()
    const endAfter = async (ms: number) => {
      await tab.clock.pass(ms)
      tab.done()
      tab.stream().send('ping', { version: 10 })
      tab.stream().fail()
      const before = tab.clock.now()
      while (!tab.stream().isOpen) await tab.clock.pass(SECOND / 2)
      assert.deepEqual(tab.done(), ['close', 'changes 10', 'stream 10'])
      return (tab.clock.now() - before) / SECOND
    }
    assert.deepEqual([await endAfter(0), await endAfter(SECOND), await endAfter(SECOND), await endAfter(20 * SECOND), await endAfter(0)], [1, 2, 4, 1, 2])
  })

  test('while the API is away it asks less and less often, and the page keeps what it has', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    tab.on.changes = () => new ApiError(502, 'unknown', 'The request failed.')
    tab.stream().fail()
    await tab.clock.pass(600 * SECOND)
    const asked = tab.done().filter((one) => one.startsWith('changes')).length
    assert.ok(asked > 15 && asked < 30, `${asked} times`)
    assert.deepEqual([tab.state(), tab.titles()], [['ready', false], ['Issue 1']])
    tab.on.changes = () => change(10, 20)
    await tab.clock.pass(30 * SECOND)
    assert.deepEqual([tab.state(), tab.titles(), tab.done().slice(0, 2)], [['ready', true], ['Version 20'], ['changes 10', 'stream 20']])
  })

  test('a stream that never works: asks every 5 seconds all the same, once 45 have passed', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    for (let i = 0; i < 90; i++) {
      if (tab.stream().isOpen) tab.stream().fail()
      await tab.clock.pass(SECOND)
    }
    const { log, clock } = tab
    log.length = 0
    let since = clock.now()
    const gaps: number[] = []
    while (gaps.length < 12) {
      await clock.pass(SECOND / 2)
      if (tab.stream().isOpen) tab.stream().fail()
      if (tab.done().some((one) => one.startsWith('changes'))) {
        gaps.push(clock.now() - since)
        since = clock.now()
      }
    }
    assert.ok(Math.max(...gaps) <= 5.5 * SECOND, gaps.join())
    assert.deepEqual(tab.state(), ['ready', true])
  })

  test('a stream that connects and stays silent: asks every 5 seconds from 45 on, until one delivers', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    await tab.clock.pass(44 * SECOND)
    assert.deepEqual(tab.done(), [])
    let version = 10
    tab.on.changes = ({ version: since }) => change(since, ++version)
    await tab.clock.pass(21 * SECOND)
    const asked = tab.done().filter((one) => one.startsWith('changes'))
    assert.deepEqual(asked, ['changes 10', 'changes 11', 'changes 12', 'changes 13', 'changes 14'])
    assert.deepEqual([tab.state(), tab.titles()], [['ready', true], ['Version 15']])
    // The silent one was replaced, in case it only looked open.
    assert.equal(tab.streams.length, 2)

    tab.on.changes = ({ version: since }) => ({ from: since, to: since })
    tab.stream().send('ping', { version })
    tab.done()
    await tab.clock.pass(44 * SECOND)
    assert.deepEqual(tab.done(), [])
  })

  test('a ping or a change from further on than the copy: asks for what is missing', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    tab.stream().send('ping', { version: 10 })
    await settle()
    assert.deepEqual(tab.done(), [])
    tab.on.changes = () => change(10, 13)
    tab.stream().send('ping', { version: 13 })
    await settle()
    assert.deepEqual([tab.done(), tab.titles()], [['changes 10'], ['Version 13']])
    tab.on.changes = () => change(13, 16)
    tab.stream().send('change', change(15, 16, 'Too early'))
    assert.deepEqual(tab.titles(), ['Version 13'])
    await settle()
    assert.deepEqual([tab.done(), tab.titles()], [['changes 13'], ['Version 16']])
  })

  test('an answer that was overtaken by the stream changes nothing', async () => {
    const tab = open()
    await tab.start()
    const answer = promise<object>()
    tab.on.changes = () => answer.kept
    tab.stream().send('ping', { version: 11 })
    tab.stream().send('change', change(10, 12))
    answer.keep(change(10, 11))
    await settle()
    assert.deepEqual([tab.titles(), tab.copy.position().version], [['Version 12'], 12])
  })
})

describe('starting over', () => {
  for (const how of ['stream', 'changes'] as const) {
    test(`a reset from ${how}: keeps what is shown until everything is there`, async () => {
      const tab = open()
      await tab.start()
      tab.done()
      const answer = promise<object>()
      tab.on.bootstrap = () => answer.kept
      const old = tab.stream()
      if (how === 'stream') tab.stream().send('reset', { reset: true, schema: 4 })
      else {
        tab.on.changes = () => ({ reset: true, schema: 4 })
        tab.stream().send('ping', { version: 11 })
      }
      await settle()
      assert.deepEqual(tab.done().filter((one) => !one.startsWith('changes')), ['close', 'bootstrap'])
      assert.deepEqual([tab.state()[0], tab.titles(), tab.engine.isBehind()], ['ready', ['Issue 1'], true])
      answer.keep(everything({ issue: [issue('2')] }, { version: 3, epoch: 'second' }))
      await settle()
      assert.deepEqual([tab.titles(), tab.copy.position(), tab.done()], [['Issue 2'], { version: 3, epoch: 'second' }, ['stream 3']])
      assert.equal(tab.engine.isBehind(), false)
      // Versions of the earlier epoch mean nothing any more.
      old.send('change', change(2, 90, 'Old epoch'))
      assert.deepEqual(tab.titles(), ['Issue 2'])
    })
  }

  for (const [what, late] of [['a reset as well', { reset: true, schema: 4 }], ['from before it', change(10, 11)]] as const) {
    test(`a reset while changes are being read, whose answer is ${what}: reads everything once, and nothing failed`, async () => {
      const tab = open()
      await tab.start()
      tab.done()
      const [changes, all] = [promise<object>(), promise<object>()]
      tab.on.changes = () => changes.kept
      tab.on.bootstrap = () => all.kept
      tab.stream().send('ping', { version: 11 })
      tab.stream().send('reset', { reset: true, schema: 4 })
      changes.keep(late)
      await settle()
      assert.deepEqual([tab.engine.status().error, tab.engine.isBehind(), tab.done()], [null, true, ['changes 10', 'close', 'bootstrap']])
      all.keep(everything({ issue: [issue('2')] }, { version: 12 }))
      await settle()
      assert.deepEqual([tab.titles(), tab.engine.isBehind(), tab.done()], [['Issue 2'], false, ['stream 12']])
    })
  }

  test('an API that resets again and again is not asked for everything in a loop', async () => {
    const tab = open()
    tab.on.changes = () => ({ reset: true, schema: 4 })
    await tab.start()
    for (let i = 0; i < 300; i++) {
      if (tab.stream().isOpen) tab.stream().send('reset', { reset: true, schema: 4 })
      await tab.clock.pass(SECOND)
    }
    const asked = tab.done().filter((one) => one === 'bootstrap').length
    assert.ok(asked < 20, `${asked} times`)
  })

  test('nor is one whose stream ends each time as well', async () => {
    const tab = open()
    tab.on.changes = () => ({ reset: true, schema: 4 })
    await tab.start()
    for (let i = 0; i < 600; i++) {
      for (let j = 0; j < 5; j++) {
        if (tab.stream().isOpen) tab.stream().fail()
        await settle()
      }
      await tab.clock.pass(SECOND / 2)
    }
    const asked = tab.done().filter((one) => one === 'bootstrap').length
    assert.ok(asked < 20, `${asked} times`)
  })

  test('the API knows newer rows: loads the page anew, and goes no further', async () => {
    const tab = open({ kept })
    tab.on.changes = () => ({ reset: true, schema: 5 })
    tab.on.loadAnew = () => true
    await tab.start()
    await tab.clock.pass(600 * SECOND)
    assert.deepEqual([tab.done(), tab.titles()], [['changes 7', 'load anew'], ['Saved']])
  })

  test('if that brought back the same page, it waits, says so, and never uses rows it does not know', async () => {
    const tab = open()
    tab.on.bootstrap = () => everything({ issue: [issue('1', { title: 'Newer' })] }, { schema: 5 })
    await tab.start()
    assert.deepEqual(tab.state(), ['failed', false])
    assert.match(tab.engine.status().error.message, /has been updated/)
    await tab.clock.pass(120 * SECOND)
    assert.ok(tab.done().filter((one) => one === 'bootstrap').length < 12)
    assert.equal(tab.copy.position(), null)
    assert.deepEqual(tab.written, [])
  })

  for (const [what, saved] of [['with something to show', kept], ['with nothing yet', null]] as const) {
    test(`the API knows older rows, ${what}: waits until the update is through`, async () => {
      const tab = open({ kept: saved })
      let schema = 3
      tab.on.changes = ({ version }) => (schema === 4 ? change(version, 8) : { reset: true, schema })
      tab.on.bootstrap = () => everything({ issue: [issue('1', { title: 'Older' })] }, { schema })
      await tab.start()
      assert.deepEqual([tab.state(), tab.titles()], saved ? [['ready', false], ['Saved']] : [['failed', false], []])
      assert.match(tab.engine.status().error.message, /is being updated/)
      await tab.clock.pass(20 * SECOND)
      assert.ok(!tab.log.some((one) => one.startsWith('load anew')))
      assert.ok(tab.done().length < 8)
      schema = 4
      await tab.clock.pass(30 * SECOND)
      assert.deepEqual([tab.state(), tab.titles()], [['ready', true], [saved ? 'Version 8' : 'Older']])
    })
  }

  test('a reset on the stream because of an update does not read everything', async () => {
    const tab = open()
    await tab.start()
    tab.done()
    tab.on.changes = () => ({ reset: true, schema: 1 })
    tab.stream().send('reset', { reset: true, schema: 1 })
    await tab.clock.pass(5 * SECOND)
    assert.ok(!tab.log.includes('bootstrap'), tab.log.join())
  })
})

describe('someone else may be signed in', () => {
  const lose: [string, (tab: ReturnType<typeof open>) => void][] = [
    ['gone', (tab) => tab.stream().send('gone', { reason: 'signed_out' })],
    ['left', (tab) => tab.stream().send('gone', { reason: 'left' })],
    ['401', (tab) => {
      tab.on.changes = () => new UnauthorizedError(401, 'unauthorized', 'Sign in.')
      tab.stream().fail()
    }],
    ['viewer_changed', (tab) => {
      tab.on.changes = () => new ApiError(409, 'viewer_changed', 'No.')
      tab.stream().fail()
    }],
  ]
  for (const [what, happen] of lose) {
    test(`${what}: stops until it is known, and goes on if it is the same person`, async () => {
      const tab = open()
      await tab.start()
      happen(tab)
      await settle()
      assert.deepEqual([tab.lost(), tab.left()], [1, what === 'left' ? 1 : 0])
      tab.done()
      await tab.look({ isVisible: false })
      await tab.look({ isVisible: true })
      await tab.clock.pass(600 * SECOND)
      assert.deepEqual([tab.done(), tab.lost(), tab.stream().isOpen], [[], 1, false])

      tab.on.changes = () => change(10, 11)
      tab.engine.resume()
      await settle()
      assert.deepEqual([tab.done(), tab.titles()], [['changes 10', 'stream 11'], ['Version 11']])
    })
  }

  test('an API that keeps saying so is asked less and less often', async () => {
    const tab = open({ kept })
    tab.on.changes = () => new UnauthorizedError(401, 'unauthorized', 'Sign in.')
    await tab.start()
    for (let i = 0; i < 60; i++) {
      tab.engine.resume()
      await tab.clock.pass(SECOND)
    }
    assert.ok(tab.lost() < 8, `${tab.lost()} times`)
  })

  test('once it is stopped, nothing that still comes in counts', async () => {
    const tab = open()
    await tab.start()
    const answer = promise<object>()
    tab.on.changes = () => answer.kept
    tab.stream().send('ping', { version: 11 })
    tab.engine.stop()
    answer.keep(change(10, 11))
    tab.stream().send('change', change(10, 12))
    await tab.clock.pass(600 * SECOND)
    assert.deepEqual([tab.titles(), tab.clock.waiting(), tab.lost()], [['Issue 1'], 0, 0])
  })
})
