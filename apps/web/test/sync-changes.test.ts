/** Changing things: what shows before the API has answered, what stays when it refuses, and what it is sent. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { everything, issue, label, member, news, openModules, promise, project, settle, status, team } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { createCopy } = await modules.load('sync/copy.ts')
const { createViews } = await modules.load('sync/views.ts')
const { createChanges } = await modules.load('sync/changes.ts')
const { guessKeys } = await modules.load('sync/pending.ts')
const { ConnectionError } = await modules.load('api/client.ts')
const { ApiError } = await modules.load('api/client.ts')

const refusal = (code = 'invalid_request', status = 400) => new ApiError(status, code, 'No.')

interface Request {
  path: string
  body: any
  /** `version`: null if the API does not say. */
  answer: (data: unknown, version?: number | null) => Promise<void>
  refuse: (error?: unknown) => Promise<void>
}

function open(rows: Record<string, unknown[]> = {}) {
  const copy = createCopy()
  const views = createViews(copy)
  copy.replace(everything({ team: [team('eng', { nextIssueNumber: 5 })], ...rows }))
  const requests: Request[] = []
  const details = new Map<string, any>()
  const connection = { isOnline: true }
  let waits = 0
  let made = 0
  const changes = createChanges(copy, {
    send: (method: string, path: string, body?: unknown) => {
      const { kept, keep, fail } = promise<object>()
      requests.push({
        path: `${method} ${path}`,
        body: structuredClone(body),
        answer: (data, version = 11) => (keep({ data, version }), settle()),
        refuse: (error = refusal()) => (fail(error), settle()),
      })
      return kept
    },
    details: { hold: async (key: string) => (shown: unknown) => details.set(key, shown), forget: (key: string) => details.delete(key) },
    findIssue: views.idOf,
    me: 'ada',
    isOnline: () => connection.isOnline,
    now: () => Date.UTC(2026, 0, 20),
    newId: () => `new${++made}`,
    onMade: () => void waits++,
  })
  /** Whatever becomes of a change, as `[ok, answer or error]`. */
  const outcome = async (change: Promise<unknown>) => change.then((value) => ['ok', value], (error) => ['refused', error])
  return {
    copy, views, changes, requests, details, connection, outcome,
    waits: () => waits,
    paths: () => requests.map(({ path }) => path),
    show: (id: string, ...fields: string[]) => {
      const shown = views.issue(id)
      return shown && fields.map((field) => shown[field])
    },
    keys: () => views.issues().map(({ key }: any) => key),
  }
}
/** As the API answers a change to an issue. */
const wire = (id: string, more = {}) => ({ ...issue(id), description: '', assignee: null, project: null, labels: [], parent: null, subIssueCount: 0, subIssueDoneCount: 0, activity: [], ...more })

describe('a change', () => {
  test('to the theme shows at once, and goes back if it is refused', async () => {
    const [nord, ayu] = ['nord', 'ayu'].map((id) => ({ id, name: id, type: 'dark' }))
    const { copy, changes, requests, outcome } = open()
    const own = () => copy.get('preferences', 'ada')
    void changes.setPreferences({ theme: nord, importedTheme: nord })
    assert.deepEqual(own(), { id: 'ada', theme: nord, importedTheme: nord })
    const second = outcome(changes.setPreferences({ theme: ayu }))
    assert.deepEqual(own(), { id: 'ada', theme: ayu, importedTheme: nord })
    await settle()
    await requests[0].answer(null)
    await requests[1].refuse()
    assert.equal((await second)[0], 'refused')
    assert.deepEqual(own(), { id: 'ada', theme: nord, importedTheme: nord })
  })

  test('shows at once, and stays until the copy has it, without the old value coming back', async () => {
    const { copy, changes, requests, show, waits } = open({ issue: [issue('1')] })
    const seen: string[] = []
    copy.subscribe(() => seen.push(show('1', 'status')[0]))
    void changes.updateIssue('ENG-1', { statusId: 'done' })
    assert.deepEqual(show('1', 'status'), ['done'])
    await settle()
    assert.deepEqual([requests[0].path, requests[0].body], ['PATCH /issues/1', { statusId: 'done' }])
    await requests[0].answer(wire('1', { status: 'done' }), 13)
    assert.equal(waits(), 1)
    // Something else arrives first, still with the status from before.
    copy.apply({ from: 10, to: 12, rows: { issue: [issue('1', { title: 'New' })] } })
    assert.deepEqual(show('1', 'title', 'status'), ['New', 'done'])
    copy.apply({ from: 12, to: 13, rows: { issue: [issue('1', { title: 'New', status: 'done' })] } })
    assert.deepEqual(new Set(seen), new Set(['done']))
    // From here on it is the copy that says what it is.
    copy.apply({ from: 13, to: 14, rows: { issue: [issue('1', { status: 'backlog' })] } })
    assert.deepEqual(show('1', 'status'), ['backlog'])
  })

  test('goes when the answer comes, if the copy was faster', async () => {
    const { copy, changes, requests, show, waits } = open({ issue: [issue('1')] })
    void changes.updateIssue('1', { statusId: 'done' })
    await settle()
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('1', { status: 'done' })] } })
    copy.apply({ from: 11, to: 12, rows: { issue: [issue('1', { status: 'todo' })] } })
    assert.deepEqual(show('1', 'status'), ['done'])
    await requests[0].answer(wire('1', { status: 'done' }), 11)
    assert.deepEqual([show('1', 'status'), waits()], [['todo'], 0])
  })

  test('is taken back if it is refused, and what came in meanwhile stays', async () => {
    const { copy, changes, requests, show, outcome } = open({ issue: [issue('1')] })
    const change = outcome(changes.updateIssue('1', { title: 'Mine', statusId: 'done' }))
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('1', { title: 'Theirs', priority: 'high' })] } })
    assert.deepEqual(show('1', 'title', 'status', 'priority'), ['Mine', 'done', 'high'])
    await settle()
    await requests[0].refuse(refusal('confirm_public', 409))
    assert.deepEqual(show('1', 'title', 'status', 'priority'), ['Theirs', 'todo', 'high'])
    const [how, error] = await change
    assert.deepEqual([how, error.code, error instanceof ApiError], ['refused', 'confirm_public', true])
  })

  for (const first of ['refused', 'made'] as const) {
    test(`two to one issue, the first is ${first}: sent in order, and the second holds`, async () => {
      const { copy, changes, requests, show, outcome, paths } = open({ issue: [issue('1')] })
      const one = outcome(changes.updateIssue('1', { statusId: 'done', title: 'First' }))
      const two = outcome(changes.updateIssue('1', { priority: 'high', title: 'Second' }))
      assert.deepEqual(show('1', 'status', 'priority', 'title'), ['done', 'high', 'Second'])
      await settle()
      assert.equal(paths().length, 1)
      if (first === 'refused') await requests[0].refuse()
      else await requests[0].answer(wire('1', { status: 'done', title: 'First' }), 11)
      assert.equal((await one)[0], first === 'refused' ? 'refused' : 'ok')
      const status = first === 'refused' ? 'todo' : 'done'
      assert.deepEqual(show('1', 'status', 'priority', 'title'), [status, 'high', 'Second'])
      assert.deepEqual(requests[1].body, { priority: 'high', title: 'Second' })
      // The first arrives on its own.
      if (first === 'made') copy.apply({ from: 10, to: 11, rows: { issue: [issue('1', { status, title: 'First' })] } })
      assert.deepEqual(show('1', 'status', 'priority', 'title'), [status, 'high', 'Second'])
      await requests[1].answer(wire('1'), 12)
      assert.equal((await two)[0], 'ok')
      copy.apply({ from: copy.position().version, to: 12, rows: { issue: [issue('1', { status, priority: 'high', title: 'Second' })] } })
      assert.deepEqual(show('1', 'status', 'priority', 'title'), [status, 'high', 'Second'])
    })
  }

  test('to different issues does not wait for another', async () => {
    const { changes, paths } = open({ issue: [issue('1'), issue('2')] })
    void changes.updateIssue('1', { statusId: 'done' })
    void changes.updateIssue('2', { statusId: 'done' })
    await settle()
    assert.deepEqual(paths(), ['PATCH /issues/1', 'PATCH /issues/2'])
  })

  test('without a version, or with one from before the history began anew, goes with the first answer asked for since', async () => {
    for (const version of [null, 900]) {
      const { copy, changes, requests, show } = open({ issue: [issue('1')] })
      void changes.updateIssue('1', { statusId: 'done' })
      await settle()
      const early = copy.tick()
      await requests[0].answer(wire('1', { status: 'done' }), version)
      assert.equal(copy.isWaiting(), true)
      if (version === null) copy.apply({ from: 10, to: 10 }, early)
      else copy.replace(everything({ issue: [issue('1')] }, { version: 3, epoch: 'second' }), early)
      assert.deepEqual(show('1', 'status'), ['done'])
      const { version: at } = copy.position()
      copy.apply({ from: at, to: at + 1, rows: { issue: [issue('1', { status: 'backlog' })] } }, copy.tick())
      assert.deepEqual([show('1', 'status'), copy.isWaiting()], [['backlog'], false])
    }
  })

  test('is not taken for known only because the new history has got further than the old one', async () => {
    const { copy, changes, requests, show } = open({ issue: [issue('1')] })
    void changes.updateIssue('1', { statusId: 'done' })
    await settle()
    const early = copy.tick()
    await requests[0].answer(wire('1', { status: 'done' }), 11)
    copy.replace(everything({ issue: [issue('1')] }, { version: 50, epoch: 'second' }), early)
    assert.deepEqual(show('1', 'status'), ['done'])
  })

  test('offline fails at once, shows nothing, and is not sent later', async () => {
    const { changes, connection, requests, show, outcome } = open({ issue: [issue('1')] })
    const sent = outcome(changes.updateIssue('1', { title: 'Sent' }))
    const waiting = outcome(changes.updateIssue('1', { statusId: 'done' }))
    await settle()
    connection.isOnline = false
    const [how, error] = await outcome(changes.updateIssue('1', { priority: 'high' }))
    assert.deepEqual([how, error instanceof ConnectionError], ['refused', true])
    assert.match(error.message, /offline/)
    assert.deepEqual(show('1', 'priority'), ['none'])
    // Nor is one that was waiting for its turn.
    await requests[0].refuse(new ConnectionError('Gone.'))
    assert.deepEqual([(await sent)[0], (await waiting)[0]], ['refused', 'refused'])
    connection.isOnline = true
    await settle()
    assert.equal(requests.length, 1)
    assert.deepEqual(show('1', 'title', 'status', 'priority'), ['Issue 1', 'todo', 'none'])
  })

  test('puts names, a parent and a project on an issue, and ids into the request', async () => {
    const { changes, requests, views, show } = open({ issue: [issue('1'), issue('2')], label: [label('a'), label('b')], project: [project('p')] })
    void changes.updateIssue('1', { labels: [{ id: 'b', name: 'x' }, { id: 'a', name: 'x' }], parent: { key: 'ENG-2', title: '', status: 'todo' }, project: { id: 'p', name: 'x' }, confirmPublic: true })
    await settle()
    assert.deepEqual(requests[0].body, { labelIds: ['b', 'a'], projectId: 'p', parentKey: '2', confirmPublic: true })
    const [labels, parent] = show('1', 'labels', 'parent')
    assert.deepEqual([labels.map(({ id }: any) => id), parent.key, views.issue('2').subIssueCount], [['a', 'b'], 'ENG-2', 1])
    // A project with work in a team belongs to it.
    assert.deepEqual([views.projects('eng').map(({ id, issueCount }: any) => [id, issueCount]), views.project('p').teams.length], [[['p', 1]], 1])
  })
})

describe('a new issue', () => {
  test('guesses count those that are still on their way, team by team', () => {
    const creation = (id: string, teamId = 'eng', number: number | null = null) => ({ id, teamId, number })
    const teamOf = (id: string) => ({ key: id.toUpperCase(), nextIssueNumber: id === 'eng' ? 5 : 1 })
    const guess = (...creations: object[]) => [...guessKeys(creations, teamOf).values()]
    assert.deepEqual(guess(creation('a'), creation('b'), creation('c', 'ops'), creation('d')), ['ENG-5', 'ENG-6', 'OPS-1', 'ENG-7'])
    // Once a number is known, others go on from there.
    assert.deepEqual(guess(creation('a', 'eng', 8), creation('b')), ['ENG-8', 'ENG-9'])
    assert.deepEqual(guess(creation('a', 'eng', 5), creation('b')), ['ENG-5', 'ENG-6'])
  })

  test('shows at once with a guessed key, and gets the real one', async () => {
    const { copy, changes, requests, keys, views, outcome } = open({ issue: [issue('1'), issue('4')] })
    const one = outcome(changes.createIssue({ id: 'new1', teamId: 'eng', title: 'One', description: 'Text' }))
    void changes.createIssue({ id: 'new2', teamId: 'eng', title: 'Two' })
    assert.deepEqual(keys(), ['ENG-1', 'ENG-4', 'ENG-5', 'ENG-6'])
    assert.deepEqual([copy.textOf('new1').description, copy.isBeingCreated('new1')], ['Text', true])
    await settle()
    assert.deepEqual([requests.length, requests[0].path, requests[0].body], [1, 'POST /issues', { id: 'new1', teamId: 'eng', title: 'One', description: 'Text' }])
    // Someone else was faster.
    await requests[0].answer(wire('new1', { key: 'ENG-6', title: 'One' }), 13)
    const [, made] = await one
    assert.deepEqual([made.id, made.key], ['new1', 'ENG-6'])
    assert.deepEqual([keys(), copy.isBeingCreated('new1')], [['ENG-1', 'ENG-4', 'ENG-6', 'ENG-7'], false])
    copy.apply({ from: 10, to: 13, rows: { issue: [issue('5'), issue('new1', { key: 'ENG-6', title: 'One' })], team: [team('eng', { nextIssueNumber: 7 })] } })
    assert.deepEqual(keys().sort(), ['ENG-1', 'ENG-4', 'ENG-5', 'ENG-6', 'ENG-7'])
    assert.equal(views.issue('new1').key, 'ENG-6')
  })

  test('that the copy has before the answer comes is there once, and does not count twice', async () => {
    const { copy, changes, requests, keys, waits } = open()
    void changes.createIssue({ id: 'new1', teamId: 'eng', title: 'One' })
    void changes.createIssue({ id: 'new2', teamId: 'eng', title: 'Two' })
    await settle()
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('new1', { key: 'ENG-5' })], team: [team('eng', { nextIssueNumber: 6 })] } })
    assert.deepEqual(keys(), ['ENG-5', 'ENG-6'])
    await requests[0].answer(wire('new1', { key: 'ENG-5' }), 11)
    assert.deepEqual([keys(), waits()], [['ENG-5', 'ENG-6'], 0])
  })

  test('is changed, commented on and deleted by its id, and not before it exists', async () => {
    const { changes, requests, show, paths, views } = open()
    void changes.createIssue({ id: 'new1', teamId: 'eng', title: 'One' })
    void changes.updateIssue('ENG-5', { title: 'Better' })
    void changes.addComment('new1', { body: 'Hi', files: [] })
    void changes.createIssue({ id: 'new2', teamId: 'eng', title: 'Part', parent: { key: 'ENG-5', title: 'One', status: 'todo' } })
    assert.deepEqual(show('new1', 'title', 'subIssueCount'), ['Better', 1])
    await settle()
    assert.deepEqual(paths(), ['POST /issues'])
    await requests[0].answer(wire('new1', { key: 'ENG-9' }), 11)
    assert.deepEqual([show('new1', 'title', 'key'), paths().at(-1), requests[1].body], [['Better', 'ENG-9'], 'PATCH /issues/new1', { title: 'Better' }])
    await requests[1].answer(wire('new1'), 12)
    await requests[2].answer(wire('new1'), 13)
    assert.deepEqual([paths().slice(2), requests[3].body.parentKey], [['POST /issues/new1/comments', 'POST /issues'], 'new1'])
    void changes.deleteIssue('new1')
    assert.equal(views.issue('new1'), null)
  })

  test('that is refused takes along what was waiting for it, which is never sent', async () => {
    const { changes, requests, views, outcome } = open()
    const all = [
      outcome(changes.createIssue({ id: 'new1', teamId: 'eng', title: 'One' })),
      outcome(changes.updateIssue('new1', { title: 'Better' })),
      outcome(changes.createIssue({ id: 'new2', teamId: 'eng', title: 'Part', parent: { id: 'new1', key: 'ENG-5', title: 'One', status: 'todo' } })),
    ]
    await settle()
    await requests[0].refuse(refusal('confirm_public', 409))
    assert.deepEqual((await Promise.all(all)).map(([how, error]) => [how, error.code]), Array(3).fill(['refused', 'confirm_public']))
    assert.deepEqual([requests.length, views.issues()], [1, []])
  })

  test('that was created although nobody heard so can be changed once the copy has it', async () => {
    const { copy, changes, requests, outcome, show } = open()
    const created = outcome(changes.createIssue({ id: 'x', teamId: 'eng', title: 'Lost' }))
    await settle()
    await requests[0].refuse(new ConnectionError('No answer.'))
    assert.equal((await created)[0], 'refused')
    assert.equal((await outcome(changes.updateIssue('x', { statusId: 'done' })))[0], 'refused')
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('x')] } })
    void changes.updateIssue('x', { statusId: 'done' })
    await settle()
    assert.deepEqual([requests[1].path, show('x', 'status')], ['PATCH /issues/x', ['done']])
  })

  test('has a project and a label that are on their way themselves', async () => {
    const { copy, changes, requests, show, views } = open()
    void changes.createLabel('Bug')
    void changes.createProject({ name: 'Launch' })
    const [bug] = views.labels()
    const [launch] = views.projects()
    void changes.createIssue({ id: 'new1', teamId: 'eng', title: 'One', labels: [bug], project: launch })
    assert.deepEqual(show('ENG-5', 'labels', 'project'), [[{ id: 'new1', name: 'Bug' }], { id: 'new2', name: 'Launch' }])
    await settle()
    assert.equal(requests.length, 2)
    await requests[0].answer({ id: 'real-label', name: 'Bug' }, 11)
    await requests[1].answer({ id: 'real-project', name: 'Launch' }, 12)
    assert.deepEqual([requests[2].body.labelIds, requests[2].body.projectId], [['real-label'], 'real-project'])
    assert.deepEqual(show('ENG-5', 'labels', 'project'), [[{ id: 'real-label', name: 'Bug' }], { id: 'real-project', name: 'Launch' }])
    // A page that was opened with the first id goes on working.
    assert.deepEqual([views.project('new2').id, views.project('new2').issueCount], ['real-project', 1])
    copy.apply({ from: 10, to: 12, rows: { label: [label('real-label', { name: 'Bug' })], project: [project('real-project', { name: 'Launch' })] } })
    assert.deepEqual([views.labels().length, views.projects().length], [1, 1])
  })

  test('in a team that is on its way itself', async () => {
    const { changes, requests, keys, views } = open()
    void changes.createTeam({ name: 'Design', key: 'des' })
    const design = views.teams().find(({ key }: any) => key === 'DES')
    assert.equal(design.joined, true)
    void changes.createIssue({ id: 'new2', teamId: design.id, title: 'One' })
    assert.deepEqual(keys(), ['DES-1'])
    await settle()
    await requests[0].answer({ id: 'design', name: 'Design', key: 'DES', icon: 'flag', color: '#000', joined: true }, 11)
    assert.deepEqual([requests[1].body.teamId, keys()], ['design', ['DES-1']])
  })
})

describe('text, which is not in the copy', () => {
  test('shows until the answer has taken its place where the text is read from', async () => {
    const { copy, changes, requests, details } = open({ issue: [issue('1')] })
    void changes.updateIssue('1', { description: 'Mine' })
    void changes.addComment('1', { body: 'Hi', files: [] })
    assert.deepEqual([copy.textOf('1').description, copy.textOf('1').comments.length], ['Mine', 1])
    await settle()
    /** The comment is never there twice, nor missing: once in the timeline, or once on top of it. */
    const seen: number[] = []
    copy.subscribe(() => seen.push((details.get('ENG-1')?.activity.length ?? 0) + (copy.textOf('1')?.comments.length ?? 0)))
    await requests[0].answer(wire('1', { description: 'Mine' }), 11)
    assert.deepEqual([details.get('ENG-1').description, copy.textOf('1').description], ['Mine', undefined])
    await requests[1].answer(wire('1', { description: 'Mine', activity: [{ id: 'c', type: 'commented', actor: null, target: null, body: 'Hi', attachments: [], createdAt: '2026-01-01T00:00:00.000Z', replies: [] }] }), 12)
    assert.deepEqual([copy.textOf('1'), new Set(seen)], [undefined, new Set([1])])
  })

  test('comes with its files, which are uploaded before the comment', async () => {
    const { copy, changes, requests, outcome } = open({ issue: [issue('1')] })
    const uploads: [string, unknown][] = []
    const answers = [204, 204, 413]
    globalThis.fetch = async (url, init) => (uploads.push([String(url), init?.body]), new Response(null, { status: answers.shift() }))
    const files = [new File(['one'], 'a.txt'), new File(['three'], 'b.txt')]
    const sent = outcome(changes.addComment('1', { body: 'Look', files }))
    assert.deepEqual(copy.textOf('1').comments[0].attachments, [{ name: 'a.txt', size: 3 }, { name: 'b.txt', size: 5 }])
    await settle()
    await requests[0].answer({ id: 'x', uploadUrl: '/api/x' })
    await requests[1].answer({ id: 'y', uploadUrl: 'https://bucket/y' })
    assert.deepEqual(uploads, [['/api/x', files[0]], ['https://bucket/y', files[1]]])
    assert.deepEqual(requests.map(({ path }) => path), ['POST /issues/1/attachments', 'POST /issues/1/attachments', 'POST /issues/1/comments'])
    assert.deepEqual([requests[0].body, requests[2].body], [{ name: 'a.txt', size: 3 }, { body: 'Look', attachmentIds: ['x', 'y'], parentId: undefined }])
    await requests[2].answer(wire('1'), 12)
    assert.equal((await sent)[0], 'ok')

    const refused = outcome(changes.addComment('1', { body: 'Again', files: [files[0]] }))
    await settle()
    await requests[3].answer({ id: 'z', uploadUrl: '/api/z' })
    assert.equal((await refused)[1].message, 'a.txt could not be uploaded.')
    assert.deepEqual([requests.length, copy.textOf('1')], [4, undefined])
  })

  test('is taken back with the change', async () => {
    const { copy, changes, requests, outcome } = open({ issue: [issue('1')] })
    const change = outcome(changes.addComment('1', { body: 'Hi', files: [] }))
    await settle()
    await requests[0].refuse()
    assert.deepEqual([copy.textOf('1'), (await change)[0]], [undefined, 'refused'])
  })
})

describe('other changes', () => {
  test('a parent the copy does not have goes by its id, as its key may be a guess', async () => {
    const { changes, requests } = open({ issue: [issue('1')] })
    void changes.updateIssue('1', { parent: { id: 'elsewhere', key: 'ENG-9', title: '', status: 'todo' } })
    await settle()
    assert.deepEqual(requests[0].body, { parentKey: 'elsewhere' })
  })

  test('a relation shows on both issues at once, takes the place of the one before, and is taken back if it is refused', async () => {
    const { changes, requests, show, outcome } = open({ issue: [issue('1', { relatedIds: ['2'] }), issue('2', { relatedIds: ['1'] })] })
    const shown = (id: string) => show(id, 'blockedBy', 'blocking', 'related').map((refs: any[]) => refs.map(({ key }) => key).join())
    const blocked = outcome(changes.setRelation({ id: '1', otherId: '2', type: 'blocked_by' }))
    assert.deepEqual([shown('1'), shown('2')], [['ENG-2', '', ''], ['', 'ENG-1', '']])
    const removed = outcome(changes.setRelation({ id: '2', otherId: '1', type: null }))
    assert.deepEqual([shown('1'), shown('2')], [['', '', ''], ['', '', '']])
    await settle()
    // The second is about the same two, so it waits.
    assert.deepEqual(requests.map(({ path, body }) => [path, body]), [['PUT /issues/1/relations/2', { type: 'blocked_by' }]])
    await requests[0].answer(wire('1'))
    assert.deepEqual([(await blocked)[0], requests[1].path], ['ok', 'DELETE /issues/2/relations/1'])
    await requests[1].refuse()
    assert.equal((await removed)[0], 'refused')
    assert.deepEqual([shown('1'), shown('2')], [['ENG-2', '', ''], ['', 'ENG-1', '']])
  })

  test('someone who is removed is gone at once', async () => {
    const { views, changes, requests, outcome } = open({ member: [member('ada'), member('ben')] })
    const removed = outcome(changes.removeMember('ben'))
    assert.deepEqual(views.members().map(({ id }: any) => id), ['ada'])
    await settle()
    assert.equal(requests[0].path, 'DELETE /members/ben')
    await requests[0].refuse()
    assert.equal((await removed)[0], 'refused')
    assert.equal(views.members().length, 2)
  })

  test('a project: its fields, and whether it is public', async () => {
    const { changes, requests, views, outcome } = open({ project: [project('p')] })
    void changes.updateProject('p', { name: 'New', lead: { id: 'ada', name: 'Ada' }, teamIds: ['eng'] })
    const share = outcome(changes.setProjectPublic('p', true))
    const { name, lead, teams, publicSince } = views.project('p')
    assert.deepEqual([name, lead, teams.length, publicSince !== null], ['New', { id: 'ada', name: 'Ada' }, 1, true])
    await settle()
    assert.deepEqual([requests[0].path, requests[0].body], ['PATCH /projects/p', { name: 'New', leadId: 'ada', teamIds: ['eng'] }])
    await requests[0].answer({}, 11)
    assert.deepEqual([requests[1].path, requests[1].body], ['PUT /projects/p/public', { isPublic: true }])
    await requests[1].refuse(refusal('public_projects_off', 403))
    assert.deepEqual([views.project('p').name, views.project('p').publicSince, (await share)[0]], ['New', null, 'refused'])
  })

  test('a team: its name, and who is in it', async () => {
    const { changes, requests, paths, views, outcome } = open({ team: [team('eng', { memberIds: ['ada'] })], member: [member('ada'), member('ben')] })
    const shown = () => [views.teams()[0].name, views.teams()[0].joined, views.teamMembers('eng').map(({ id }: any) => id).join()]
    const renamed = outcome(changes.updateTeam('eng', { name: 'Platform' }))
    void changes.setTeamMember('eng', { userId: 'ben', isMember: true })
    void changes.leaveTeam('eng')
    assert.deepEqual(shown(), ['Platform', false, 'ben'])
    await settle()
    await requests[0].refuse()
    assert.deepEqual([shown(), (await renamed)[0]], [['Team eng', false, 'ben'], 'refused'])
    await requests[1].answer({})
    assert.deepEqual(paths(), ['PATCH /teams/eng', 'PUT /teams/eng/members/ben', 'POST /teams/eng/leave'])
  })

  test('a private team: only its people can be given its issues, and a guest none of a team they are not in', async () => {
    const people = [member('ada'), member('ben'), member('gus', { role: 'guest' })]
    const teams = [team('eng', { memberIds: ['ada', 'gus'] }), team('ops', { memberIds: ['ada'] })]
    const { changes, requests, views, outcome } = open({ team: teams, member: people })
    const who = (...ids: string[]) => views.peopleOf(ids).map(({ id }: any) => id)
    assert.deepEqual([who('eng'), who('ops'), who('eng', 'ops')], [['ada', 'ben', 'gus'], ['ada', 'ben'], ['ada', 'ben']])
    const hidden = outcome(changes.updateTeam('eng', { isPrivate: true }))
    assert.deepEqual([who('eng'), who('eng', 'ops')], [['ada', 'gus'], ['ada']])
    await settle()
    await requests[0].refuse()
    assert.deepEqual([who('eng'), (await hidden)[0]], [['ada', 'ben', 'gus'], 'refused'])
  })

  test('showing a team to everyone sends the consent, but does not keep it', async () => {
    const { changes, requests, views } = open({ team: [team('eng', { isPrivate: true })] })
    void changes.updateTeam('eng', { isPrivate: false, confirmPublic: true })
    assert.deepEqual([views.teams()[0].isPrivate, 'confirmPublic' in views.teams()[0]], [false, false])
    await settle()
    assert.deepEqual([requests[0].path, requests[0].body], ['PATCH /teams/eng', { isPrivate: false, confirmPublic: true }])
  })

  test('someone who becomes a guest, and stays a member if that is refused', async () => {
    const { changes, requests, views } = open({ member: [member('ben')] })
    const changed = changes.setMemberRole({ id: 'ben', role: 'guest' }).catch(() => 'refused')
    assert.equal(views.members()[0].role, 'guest')
    await settle()
    assert.deepEqual([requests[0].path, requests[0].body], ['PATCH /members/ben', { role: 'guest' }])
    await requests[0].refuse()
    assert.deepEqual([await changed, views.members()[0].role], ['refused', 'member'])
  })

  test('a status: renamed and moved at once, with its issues, and as it was if that is refused', async () => {
    const statuses = [status('todo'), status('later', { category: 'todo', position: 1 }), status('doing', { category: 'in_progress' })]
    const { changes, requests, paths, views, show, outcome } = open({ status: statuses, issue: [issue('1', { statusId: 'later' })] })
    const shown = () => views.statuses().map(({ id, category, position }: any) => `${id} ${category} ${position}`)
    void changes.renameStatus({ id: 'later', name: 'Someday' })
    assert.deepEqual(show('1', 'statusName', 'status'), ['Someday', 'todo'])
    const moved = outcome(changes.moveStatus({ id: 'later', category: 'in_progress', position: 0 }))
    assert.deepEqual(shown(), ['todo todo 0', 'later in_progress 0', 'doing in_progress 1'])
    assert.deepEqual(show('1', 'statusName', 'status', 'statusPosition'), ['Someday', 'in_progress', 0])
    await settle()
    // One after the other, in the order they were made.
    assert.deepEqual(paths(), ['PATCH /statuses/later'])
    await requests[0].answer({})
    assert.deepEqual(requests[1].body, { category: 'in_progress', position: 0 })
    await requests[1].refuse()
    assert.equal((await moved)[0], 'refused')
    assert.deepEqual([shown(), show('1', 'statusName', 'status')], [['todo todo 0', 'later todo 1', 'doing in_progress 0'], ['Someday', 'todo']])
  })

  test('a status: added and deleted once the API says so, and its issues get the next one', async () => {
    const { changes, requests, views, show } = open({ status: [status('todo'), status('later', { category: 'todo', position: 1 })], issue: [issue('1')] })
    const ids = () => views.statuses().map(({ id }: any) => id)
    void changes.createStatus({ name: 'Soon', category: 'todo' })
    void changes.deleteStatus('todo')
    await settle()
    assert.deepEqual(ids(), ['todo', 'later'])
    await requests[0].answer(status('soon', { category: 'todo', position: 2 }))
    assert.deepEqual(ids(), ['todo', 'later', 'soon'])
    await requests[1].answer({})
    assert.deepEqual([ids(), show('1', 'statusId', 'statusName')], [['later', 'soon'], ['later', 'Later']])
  })

  test('labels: renamed at once and deleted once the API says so, on their issues as well', async () => {
    const { changes, requests, views, outcome } = open({ label: [label('bug'), label('docs'), label('idea')], issue: [issue('1', { labelIds: ['bug', 'docs', 'idea'] })] })
    const shown = () => [views.labels(), views.issue('1').labels].map((labels) => labels.map(({ name }: any) => name))
    const before = shown()
    const renamed = outcome(changes.renameLabel({ id: 'bug', name: 'Defect' }))
    assert.deepEqual(shown(), before.map((names) => ['Defect', ...names.slice(1)]))
    await settle()
    await requests[0].refuse(refusal('name_taken', 409))
    assert.deepEqual([(await renamed)[1].code, shown()], ['name_taken', before])
    void changes.deleteLabels(['bug', 'docs'])
    await settle()
    assert.deepEqual([requests[1].path, requests[1].body, shown()], ['POST /labels/delete', { ids: ['bug', 'docs'] }, before])
    await requests[1].answer({})
    assert.deepEqual(shown(), before.map((names) => [names[2]]))
  })

  test('a new issue without a status gets the first one that is for new issues', () => {
    const { changes, show } = open({ status: [status('b', { category: 'todo', position: 1 }), status('a', { category: 'todo' })] })
    void changes.createIssue({ id: 'x', teamId: 'eng', title: 'One' })
    assert.deepEqual(show('x', 'statusId', 'status'), ['a', 'todo'])
  })

  test('teams and labels: a name that is taken goes away again', async () => {
    const { changes, requests, views, outcome } = open({ team: [team('eng'), team('ops', { joined: false })] })
    void changes.joinTeam('ops')
    const taken = outcome(changes.createTeam({ name: 'Twin', key: 'ENG' }))
    assert.deepEqual(views.teams().map(({ key, joined }: any) => [key, joined]), [['ENG', true], ['OPS', true], ['ENG', true]])
    await settle()
    assert.deepEqual(requests.map(({ path }) => path), ['POST /teams/ops/join', 'POST /teams'])
    await requests[1].refuse(refusal('key_taken', 409))
    assert.deepEqual([views.teams().length, (await taken)[1].code], [2, 'key_taken'])
  })

  test('the inbox: read, unread, all read and deleted, in the order it was done', async () => {
    const { copy, changes, requests, paths, views } = open({ issue: [issue('1')], notification: [news('a'), news('b', { read: true }), news('c')] })
    const shown = () => views.notifications(0).map(({ id, read }: any) => `${id}${read ? '' : '*'}`).sort().join(' ')
    void changes.markAllNotificationsRead()
    assert.equal(shown(), 'a b c')
    void changes.setNotificationRead({ id: 'a', read: false })
    assert.equal(shown(), 'a* b c')
    // Whatever arrives after "all read" was pressed is new.
    copy.apply({ from: 10, to: 11, rows: { notification: [news('d')] } })
    void changes.deleteNotifications('read')
    assert.equal(shown(), 'a* d*')
    void changes.deleteNotification('a')
    assert.equal(shown(), 'd*')
    for (let i = 0; i < 4; i++) {
      await settle()
      assert.equal(requests.length, i + 1)
      await requests[i].answer(undefined, 12 + i)
    }
    assert.deepEqual(paths(), ['POST /notifications/read-all', 'PATCH /notifications/a', 'DELETE /notifications?scope=read', 'DELETE /notifications/a'])
    copy.apply({ from: 11, to: 15, deleted: { notification: ['a', 'b', 'c'] } })
    assert.deepEqual([shown(), copy.isWaiting()], ['d*', false])
  })

  test('a deleted issue takes its news along and leaves its sub-issues, before the copy says so', async () => {
    const { changes, requests, views, outcome } = open({ issue: [issue('1'), issue('2', { parentId: '1' })], notification: [news('a')] })
    const [, second] = views.issues()
    const change = outcome(changes.deleteIssue('ENG-1'))
    assert.deepEqual([views.issues().map(({ id }: any) => id), views.issue('2').parent, views.notifications(0)], [['2'], null, []])
    await settle()
    assert.equal(requests[0].path, 'DELETE /issues/1')
    await requests[0].refuse()
    assert.deepEqual([(await change)[0], views.issues()[1], views.notifications(0).length], ['refused', second, 1])
  })
})
