/** The copy that a browser keeps: what several tabs do to it, when it is too old, and whether anything goes wrong without it. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { everything, issue, label, openModules, pull, repository, settle } from './sync-helpers.ts'
import { createStorage } from './sync-storage.ts'

const modules = await openModules()
after(() => modules.close())
const { createCopy } = await modules.load('sync/copy.ts')
const { deleteSaved, isUsable, openSaved, whatToWrite } = await modules.load('sync/saved.ts')

const NAME = 'sprout.sync.ada.team'
const DAY = 24 * 60 * 60_000
const NOW = Date.UTC(2026, 0, 31)
const finish = async () => {
  for (let i = 0; i < 10; i++) await settle()
}

/** One tab of a browser. */
function openTab(storage: { factory: any }, { now = () => NOW, mayKeep = (): boolean => true } = {}) {
  const saved = openSaved('ada.team', { factory: storage.factory, now, mayKeep })
  const copy = createCopy()
  return {
    saved,
    copy,
    everything: (rows = {}, at = {}) => saved.write(copy.replace(everything(rows, at)), copy),
    apply: (answer: object) => saved.write(copy.apply(answer), copy),
  }
}
const change = (from: number, to: number, title = `Version ${to}`, more = {}) => ({ from, to, rows: { issue: [issue('1', { title })] }, ...more })
const titles = (storage: ReturnType<typeof createStorage>) => storage.rows(NAME, 'issue').map(({ title }) => title)
const version = (storage: ReturnType<typeof createStorage>) => storage.rows(NAME, 'state')[0]?.version

describe('what may be written', () => {
  const epoch = 'first'
  const saved = { version: 10, epoch }
  test('a step only goes on what it follows on', () => {
    assert.equal(whatToWrite(saved, { from: 10, to: 11, epoch }), 'step')
    assert.equal(whatToWrite(saved, { from: 8, to: 9, epoch }), 'nothing')
    assert.equal(whatToWrite(saved, { from: 8, to: 10, epoch }), 'nothing')
    assert.equal(whatToWrite(saved, { from: 9, to: 11, epoch }), 'everything')
    assert.equal(whatToWrite(saved, { from: 11, to: 12, epoch }), 'everything')
    assert.equal(whatToWrite(saved, { from: null, to: 9, epoch }), 'nothing')
    assert.equal(whatToWrite(saved, { from: null, to: 11, epoch }), 'everything')
  })
  test('one of another epoch is only replaced by a tab that has just read everything', () => {
    assert.equal(whatToWrite(saved, { from: 10, to: 11, epoch: 'second' }), 'nothing')
    assert.equal(whatToWrite(saved, { from: null, to: 3, epoch: 'second' }), 'everything')
    assert.equal(whatToWrite(undefined, { from: 10, to: 11, epoch }), 'everything')
  })
  test('one of another shape, or from more than a week ago, is not used', () => {
    const state = { version: 10, epoch, schema: 4, savedAt: NOW }
    assert.equal(isUsable(state, NOW + 6 * DAY), true)
    assert.equal(isUsable(state, NOW + 7 * DAY), false)
    assert.equal(isUsable({ ...state, schema: 3 }, NOW), false)
    assert.equal(isUsable({ ...state, schema: 5 }, NOW), false)
    assert.equal(isUsable(state, NOW - DAY), false)
    assert.equal(isUsable(undefined, NOW), false)
  })
})

describe('one tab', () => {
  test('finds what it saved after a reload, with every step since', async () => {
    const storage = createStorage()
    const tab = openTab(storage)
    assert.equal(await tab.saved.load(), null)
    tab.everything({ issue: [issue('1'), issue('2')], label: [label('a')] })
    tab.apply(change(10, 11))
    tab.apply({ from: 11, to: 12, deleted: { issue: ['2'] }, rows: { label: [label('b')] } })
    await finish()
    tab.saved.close()
    const kept = await openTab(storage).saved.load()
    assert.deepEqual([kept.version, kept.epoch, kept.schema], [12, 'first', 4])
    assert.deepEqual([kept.rows.issue.map(({ title }: any) => title), kept.rows.label.map(({ id }: any) => id)], [['Version 11'], ['a', 'b']])
  })

  test('saves a large workspace whole, a few rows at a time', async () => {
    const storage = createStorage()
    const tab = openTab(storage)
    tab.everything({ issue: Array.from({ length: 1001 }, (_, index) => issue(String(index))) })
    tab.apply({ from: 10, to: 11, deleted: { issue: ['1000'] } })
    await finish()
    assert.deepEqual([version(storage), titles(storage).length], [11, 1000])
  })

  test('saves the rows as the API sent them, not what is still on its way', async () => {
    const storage = createStorage()
    const tab = openTab(storage)
    tab.copy.replace(everything({ issue: [issue('1')] }))
    tab.copy.show({ effects: [{ entity: 'issue', id: '1', change: (row: any) => ({ ...row, title: 'Mine' }) }] })
    tab.everything({ issue: [issue('1')] })
    await finish()
    assert.deepEqual(titles(storage), ['Issue 1'])
    assert.deepEqual(Object.keys(storage.rows(NAME, 'issue')[0]), Object.keys(issue('1')))
  })

  test('drops the pull requests of a deleted repository, which the answer does not mention', async () => {
    const storage = createStorage()
    const tab = openTab(storage)
    tab.everything({ repository: [repository('web')], pull: [pull('a'), pull('b', { repositoryId: 'api' })] })
    tab.apply({ from: 10, to: 11, deleted: { repository: ['web'] } })
    await finish()
    assert.deepEqual(storage.rows(NAME, 'pull').map(({ id }) => id), ['b'])
  })

  test('uses nothing that is more than a week old, and replaces it', async () => {
    const storage = createStorage()
    openTab(storage).everything({ issue: [issue('1')] })
    await finish()
    const later = openTab(storage, { now: () => NOW + 8 * DAY })
    assert.equal(await later.saved.load(), null)
    later.everything({ issue: [issue('1', { title: 'Now' })] })
    await finish()
    assert.equal((await openTab(storage, { now: () => NOW + 9 * DAY }).saved.load()).rows.issue[0].title, 'Now')
  })

  test('is not too old if the API has said since that nothing changed', async () => {
    const storage = createStorage()
    openTab(storage).everything({ issue: [issue('1')] })
    await finish()
    const kept = (days: number) => openTab(storage, { now: () => NOW + days * DAY }).saved.load()
    const later = openTab(storage, { now: () => NOW + 6 * DAY })
    later.saved.confirm({ version: 9, epoch: 'first' })
    later.saved.confirm({ version: 10, epoch: 'second' })
    await finish()
    assert.equal(await kept(8), null)
    later.saved.confirm({ version: 10, epoch: 'first' })
    await finish()
    assert.equal((await kept(8)).version, 10)
    assert.equal(await kept(14), null)
  })
})

describe('several tabs', () => {
  test('that get the same answers save each of them once', async () => {
    const storage = createStorage()
    const tabs = [openTab(storage), openTab(storage)]
    tabs.forEach((tab) => tab.everything({ issue: [issue('1')] }))
    for (let from = 10; from < 15; from++) tabs.forEach((tab) => tab.apply(change(from, from + 1)))
    await finish()
    assert.deepEqual([version(storage), titles(storage)], [15, ['Version 15']])
  })

  test('one that is behind does not undo what another one saved', async () => {
    const storage = createStorage()
    const [ahead, behind] = [openTab(storage), openTab(storage)]
    behind.everything({ issue: [issue('1')] })
    ahead.everything({ issue: [issue('1')] })
    ahead.apply(change(10, 20))
    await finish()
    behind.apply(change(10, 12, 'Behind', { deleted: { issue: ['2'] } }))
    await finish()
    assert.deepEqual([version(storage), titles(storage)], [20, ['Version 20']])
  })

  test('one that got further than what is saved writes all it has, so nothing in between is missing', async () => {
    const storage = createStorage()
    const [first, second] = [openTab(storage), openTab(storage)]
    first.everything({ issue: [issue('1'), issue('2')] })
    second.copy.replace(everything({ issue: [issue('1'), issue('2')] }))
    second.copy.apply({ from: 10, to: 14, rows: { issue: [issue('2', { title: 'Missed' })] } })
    second.apply(change(14, 15))
    await finish()
    assert.deepEqual([version(storage), titles(storage)], [15, ['Version 15', 'Missed']])
  })

  test('one from before the history began anew leaves the new copy alone', async () => {
    const storage = createStorage()
    const [old, fresh] = [openTab(storage), openTab(storage)]
    old.everything({ issue: [issue('1')] })
    fresh.everything({ issue: [issue('1', { title: 'New' })] }, { version: 3, epoch: 'second' })
    old.apply(change(10, 11))
    await finish()
    assert.deepEqual([version(storage), titles(storage)], [3, ['New']])
  })

  test('a copy that is deleted in one tab is not written again by another', async () => {
    const storage = createStorage()
    const [here, there] = [openTab(storage), openTab(storage)]
    here.everything({ issue: [issue('1')] })
    there.everything({ issue: [issue('1')] })
    await finish()
    here.saved.close()
    await deleteSaved(storage.factory, () => true)
    there.apply(change(10, 11))
    there.everything({ issue: [issue('1')] })
    await finish()
    assert.deepEqual(storage.names(), [])
  })

  test('a page of a newer version takes the place of the older shape, and the older page goes on without', async () => {
    const storage = createStorage()
    const old = openTab(storage)
    old.everything({ issue: [issue('1')] })
    await finish()
    const opened = storage.factory.open(NAME, 5)
    await finish()
    assert.ok(opened.result)
    old.apply(change(10, 11))
    assert.equal(await openTab(storage).saved.load(), null)
    assert.equal(old.copy.position().version, 11)
  })
})

describe('without storage', () => {
  const broken: [string, () => unknown][] = [
    ['there is none', () => undefined],
    ['it cannot be listed', () => ({ open: () => assert.fail() })],
    ['it is blocked', () => ({ databases: async () => [], open: () => { throw new DOMException('Blocked.', 'SecurityError') } })],
    ['it cannot be opened', () => ({ databases: async () => [], open: () => {
      const request: any = { error: new DOMException('No.', 'UnknownError') }
      setImmediate(() => request.onerror({}))
      return request
    } })],
  ]
  for (const [what, make] of broken) {
    test(`${what}: everything goes on`, async () => {
      const factory = make()
      const tab = openTab({ factory })
      assert.equal(await tab.saved.load(), null)
      tab.everything({ issue: [issue('1')] })
      tab.apply(change(10, 11))
      await finish()
      tab.saved.close()
      await deleteSaved(factory, () => true)
      assert.equal(tab.copy.position().version, 11)
    })
  }

  test('it never answers: goes on after a moment', async () => {
    const tab = openTab({ factory: { databases: async () => [], open: () => ({}) } })
    const before = Date.now()
    assert.equal(await tab.saved.load(), null)
    assert.ok(Date.now() - before < 3000)
  })

  test('it is full: what was saved before stays whole, and it is not tried again', async () => {
    const storage = createStorage()
    const tab = openTab(storage)
    tab.everything({ issue: [issue('1')] })
    await finish()
    storage.state.isFull = true
    tab.apply(change(10, 11))
    await finish()
    storage.state.isFull = false
    tab.apply(change(11, 12))
    await finish()
    assert.deepEqual([version(storage), titles(storage)], [10, ['Issue 1']])
  })

  test('nothing is written for someone this browser no longer remembers', async () => {
    const storage = createStorage()
    const tab = openTab(storage, { mayKeep: () => false })
    tab.everything({ issue: [issue('1')] })
    await finish()
    assert.deepEqual(titles(storage), [])
  })
})

test('only the copies that are meant are deleted', async () => {
  const storage = createStorage()
  for (const viewer of ['ada.team', 'ada.other', 'ben.team']) openSaved(viewer, { factory: storage.factory, now: () => NOW, mayKeep: () => true })
  storage.factory.open('something.else', 1)
  await finish()
  await deleteSaved(storage.factory, (viewer: string) => !viewer.startsWith('ada.'))
  assert.deepEqual(storage.names(), ['something.else', 'sprout.sync.ada.other', 'sprout.sync.ada.team'])
})
