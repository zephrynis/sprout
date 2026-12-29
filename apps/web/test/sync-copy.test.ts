/** The copy of a workspace: answers in any order, what pages are shown of it, and what stays the same object. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { createRandom, day, everything, issue, label, member, news, openModules, project, pull, repository, status, team } from './sync-helpers.ts'

const modules = await openModules()
after(() => modules.close())
const { createCopy } = await modules.load('sync/copy.ts')
const { createViews } = await modules.load('sync/views.ts')
const { compareText } = await modules.load('sync/order.ts')
const { hasNewRole, readAgain, staleAfter } = await modules.load('sync/stale.ts')
const { withDetail } = await modules.load('sync/detail.ts')

function open(rows: Record<string, unknown[]> = {}) {
  const copy = createCopy()
  const views = createViews(copy)
  copy.replace(everything(rows))
  return { copy, views }
}
const titles = (views: any, filter = {}) => views.issues(filter).map(({ title }: { title: string }) => title)
const ids = (items: { id: string }[]) => items.map(({ id }) => id)

describe('answers', () => {
  test('one that starts after the end of the copy is a gap, and changes nothing', () => {
    const { copy, views } = open({ issue: [issue('1')] })
    assert.equal(copy.apply({ from: 11, to: 12, rows: { issue: [issue('1', { title: 'New' })] } }), 'gap')
    assert.deepEqual(titles(views), ['Issue 1'])
    assert.equal(copy.position().version, 10)
  })

  test('one that ends no later than the copy is ignored, also if it comes twice or late', () => {
    const { copy, views } = open({ issue: [issue('1')] })
    const second = { from: 10, to: 12, rows: { issue: [issue('1', { title: 'Second' })] } }
    copy.apply(second)
    assert.equal(copy.apply(second), 'old')
    assert.equal(copy.apply({ from: 9, to: 11, rows: { issue: [issue('1', { title: 'First' })] } }), 'old')
    assert.deepEqual(titles(views), ['Second'])
  })

  test('one that overlaps with the copy is applied, and counts from where the copy was', () => {
    const { copy, views } = open({ issue: [issue('1')] })
    const applied = copy.apply({ from: 5, to: 13, rows: { issue: [issue('1', { title: 'New' }), issue('2')] } })
    assert.deepEqual([applied.from, applied.to], [10, 13])
    assert.deepEqual(titles(views), ['New', 'Issue 2'])
  })

  test('readers are told once, when all of it is there', () => {
    const { copy, views } = open({ issue: [issue('1', { projectId: 'p' })], project: [project('p')] })
    const seen: unknown[] = []
    copy.subscribe(() => seen.push([copy.position().version, views.project('p')?.name, views.issue('1')?.title, views.issues()[0].project?.name]))
    copy.apply({ from: 10, to: 11, rows: { project: [project('p', { name: 'New' })], issue: [issue('1', { projectId: 'p', title: 'New' })] } })
    assert.deepEqual(seen, [[11, 'New', 'New', 'New']])
  })

  test('a deleted repository takes its pull requests along, which the answer does not mention', () => {
    const { copy, views } = open({ issue: [issue('1')], repository: [repository('web'), repository('api')], pull: [pull('a', { issueIds: ['1'] }), pull('b', { repositoryId: 'api' })] })
    assert.deepEqual(ids(views.issue('1').linkedPullRequests), ['a'])
    const { changed } = copy.apply({ from: 10, to: 11, deleted: { repository: ['web'] } })
    assert.deepEqual(changed.pull.map(({ id, after }: any) => [id, after]), [['a', undefined]])
    assert.deepEqual(ids(copy.everything().rows.pull), ['b'])
    assert.deepEqual(views.issue('1').linkedPullRequests, [])
  })

  test('everything anew removes what is gone, and what did not change stays the same object', () => {
    const { copy, views } = open({ issue: [issue('1'), issue('2'), issue('3')], team: [team('eng')] })
    const [, second] = views.issues()
    const teams = views.teams()
    copy.replace(everything({ issue: [issue('2'), issue('3', { title: 'New' })], team: [team('eng')] }, { version: 3, epoch: 'second' }))
    assert.deepEqual(titles(views), ['Issue 2', 'New'])
    assert.equal(views.issues()[0], second)
    assert.equal(views.teams(), teams)
    assert.deepEqual(copy.position(), { version: 3, epoch: 'second' })
  })

  test('nothing of the library that holds the rows gets out', () => {
    const { copy, views } = open({ label: [label('a')], repository: [repository('web')] })
    for (const one of [copy.get('label', 'a'), copy.everything().rows.label[0], views.labels()[0], views.repositories()[0]]) {
      assert.ok(!Object.keys(one).some((name) => name.startsWith('$')), JSON.stringify(one))
    }
  })
})

describe('what pages are shown', () => {
  test('an issue has the names behind its ids, and counts its sub-issues', () => {
    const { views } = open({
      member: [member('ada', { name: 'Ada' })],
      label: [label('b', { name: 'beta' }), label('a', { name: 'Alpha' })],
      project: [project('p')],
      issue: [issue('1', { assigneeId: 'ada', projectId: 'p', labelIds: ['b', 'a', 'gone'] }), issue('2', { parentId: '1', status: 'done' }), issue('3', { parentId: '1' }), issue('4', { parentId: 'gone' })],
    })
    const [first, second, , orphan] = views.issues()
    assert.deepEqual(first.assignee, { id: 'ada', name: 'Ada' })
    assert.deepEqual(first.project, { id: 'p', name: 'Project p' })
    assert.deepEqual(first.labels, [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'beta' }])
    assert.deepEqual([first.subIssueCount, first.subIssueDoneCount, first.subIssues], [2, 1, []])
    assert.deepEqual(second.parent, { id: '1', key: 'ENG-1', title: 'Issue 1', status: 'todo' })
    assert.equal(orphan.parent, null)
    assert.deepEqual(views.issue('ENG-1').subIssues.map(({ key, status }: any) => [key, status]), [['ENG-2', 'done'], ['ENG-3', 'todo']])
    assert.equal(views.issue('ENG-9'), null)
  })

  test('an issue names those it has a relation with, oldest first, and none that are gone', () => {
    const { copy, views } = open({
      issue: [issue('1', { blockedByIds: ['3', '2', 'gone'], blockingIds: ['4'], relatedIds: ['5'] }), issue('2', { blockingIds: ['1'] }), issue('3', { blockingIds: ['1'], createdAt: day(2) }), issue('4', { blockedByIds: ['1'] }), issue('5', { relatedIds: ['1'] })],
    })
    const keys = () => ['blockedBy', 'blocking', 'related'].map((field) => views.issue('1')[field].map(({ key }: any) => key))
    assert.deepEqual(keys(), [['ENG-2', 'ENG-3'], ['ENG-4'], ['ENG-5']])
    assert.deepEqual(views.issues()[0].blockedBy, [])
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('4', { title: 'Renamed', status: 'done', blockedByIds: ['1'] })] }, deleted: { issue: ['5'] } })
    const [blocked] = views.issue('1').blocking
    assert.deepEqual([blocked, keys()[2]], [{ id: '4', key: 'ENG-4', title: 'Renamed', status: 'done' }, []])
  })

  test('a changed name shows on everything that has it, and leaves the rest alone', () => {
    const { copy, views } = open({ member: [member('ada'), member('ben')], issue: [issue('1', { assigneeId: 'ada' }), issue('2', { assigneeId: 'ben' }), issue('3', { parentId: '1' })] })
    const [, second, third] = views.issues()
    copy.apply({ from: 10, to: 11, rows: { member: [member('ada', { name: 'Ada L.' })] } })
    assert.equal(views.issues()[0].assignee.name, 'Ada L.')
    assert.equal(views.issues()[1], second)
    assert.equal(views.issues()[2], third)
  })

  test('what a hook returns is the same object after a change that does not concern it', () => {
    const { copy, views } = open({
      team: [team('eng'), team('ops')], member: [member('ada')], label: [label('a')], project: [project('p', { teamIds: ['ops'] }), project('q')], repository: [repository('web')],
      issue: [issue('1'), issue('2', { teamId: 'ops', projectId: 'p' })], pull: [pull('a', { issueIds: ['2'] })], notification: [news('n', { issueId: '2' })],
    })
    const now = Date.parse(day(2))
    const states = ['open']
    const read = () => [
      views.issues({ teamId: 'ops' }), views.issues({ projectId: 'p' }), views.issue('2'), views.teams(), views.members(), views.labels(), views.projects(), views.projects('ops'), views.project('q'),
      views.repositories(), views.pullRequests({ view: 'all', states }, []), views.notifications(now),
    ]
    const before = read()
    const all = views.issues()
    // The number the next issue gets is part of the team's row, but nothing that is shown.
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('1', { title: 'New' }), issue('3')], team: [team('eng', { nextIssueNumber: 4 })] } })
    read().forEach((one, index) => assert.equal(one, before[index], `number ${index}`))
    assert.notEqual(views.issues(), all)
    // Nor does time alone, as long as it reads the same.
    assert.equal(views.notifications(now + 1000), before.at(-1))
    assert.notEqual(views.notifications(now + 24 * 3_600_000), before.at(-1))
  })

  test('projects count as the API does: for a team, those that are its own or have its issues, with those alone', () => {
    const { copy, views } = open({
      team: [team('eng', { name: 'b' }), team('ops', { name: 'a' })],
      project: [project('p', { name: 'b', teamIds: ['eng', 'ops', 'gone'] }), project('q', { name: 'a' }), project('r', { name: 'B' })],
      issue: [issue('1', { projectId: 'p', status: 'done' }), issue('2', { projectId: 'p', teamId: 'ops' }), issue('3', { projectId: 'q', teamId: 'ops', status: 'done' }), issue('4')],
    })
    const counts = (teamId?: string) => views.projects(teamId).map(({ id, issueCount, doneCount }: any) => [id, issueCount, doneCount])
    assert.deepEqual(counts(), [['r', 0, 0], ['q', 1, 1], ['p', 2, 1]])
    assert.deepEqual(counts('ops'), [['q', 1, 1], ['p', 1, 0]])
    assert.deepEqual(counts('eng'), [['p', 1, 1]])
    assert.deepEqual(views.project('p').teams, [{ id: 'ops', name: 'a', key: 'OPS' }, { id: 'eng', name: 'b', key: 'ENG' }])
    copy.apply({ from: 10, to: 11, rows: { issue: [issue('3', { projectId: null, teamId: 'ops' })] } })
    assert.deepEqual(counts('ops'), [['p', 1, 0]])
  })

  test('text is in the order of the database: by code point, capitals first', () => {
    const sorted = ['Zoe', 'ada', 'Émile', 'Ada', '\u{1F331}', '\uFF21', ''].sort(compareText)
    assert.deepEqual(sorted, ['', 'Ada', 'Zoe', 'ada', 'Émile', '\uFF21', '\u{1F331}'])
    assert.deepEqual(sorted, [...sorted].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))))
  })

  test('pull requests: last changed first, with their repository and issues, and the views that depend on accounts', () => {
    const github = { integrationId: 'github', accountId: '7' }
    const { views } = open({
      issue: [issue('2'), issue('10')],
      repository: [repository('web'), repository('lab', { integration: { id: 'gitlab', name: 'GitLab', provider: 'gitlab' } })],
      pull: [
        pull('a', { updatedAt: day(1), author: { id: '7', name: 'ada' }, issueIds: ['2', '10', 'gone'] }),
        pull('b', { updatedAt: day(3), reviewers: [{ id: '7', name: 'ada', state: 'pending' }] }),
        pull('c', { updatedAt: day(2), reviewers: [{ id: '7', name: 'ada', state: 'approved' }] }),
        pull('d', { updatedAt: day(2), state: 'merged' }),
        pull('e', { repositoryId: 'lab', author: { id: '7', name: 'ada' } }),
        pull('f', { repositoryId: 'gone' }),
      ],
    })
    const shown = (view: string, states: string[], accounts: object[] = []) => ids(views.pullRequests({ view, states }, accounts).pullRequests)
    assert.deepEqual(shown('all', ['draft', 'open']), ['b', 'c', 'e', 'a'])
    assert.deepEqual(shown('all', ['merged']), ['d'])
    assert.deepEqual(shown('review', ['open'], [github]), ['b'])
    assert.deepEqual(shown('created', ['open'], [github]), ['a'])
    assert.deepEqual(shown('created', ['open'], [{ ...github, accountId: '8' }]), [])
    const one = views.pullRequests({ view: 'all', states: ['open'] }, []).pullRequests.at(-1)
    assert.deepEqual([one.repository, one.integration.id, one.issues], [{ id: 'web', name: 'acme/web' }, 'github', ['ENG-10', 'ENG-2']])
    assert.ok(!('issueIds' in one || 'reviewers' in one))
  })

  test('says that finished pull requests may be missing once there are as many as are ever sent', () => {
    const finished = Array.from({ length: 500 }, (_, index) => pull(`${index}`, { state: 'merged' }))
    const { views } = open({ repository: [repository('web')], pull: finished })
    assert.equal(views.pullRequests({ view: 'all', states: ['merged'] }, []).truncated, true)
    assert.equal(views.pullRequests({ view: 'all', states: ['open'] }, []).truncated, false)
  })

  test('the inbox: newest first, without what is about something that is gone', () => {
    const run = { id: 'run', kind: 'work', issueKey: 'ENG-1', state: 'done', verdict: null, endReason: null, hasUnclearPush: false, startedAt: null, endedAt: null, follows: null }
    const { views } = open({
      issue: [issue('1')],
      repository: [repository('web'), repository('api')],
      pull: [pull('a', { number: 4 }), pull('b', { number: 5, repositoryId: 'api' })],
      notification: [
        news('1', { createdAt: day(1) }),
        news('2', { createdAt: day(2), type: 'comment', agentRunId: 'run', excerpt: 'Hello' }),
        news('3', { createdAt: day(2), issueId: 'gone' }),
        { id: '4', type: 'pull_request', event: 'merged', read: true, createdAt: day(2), actor: null, pullRequestId: 'a' },
        { id: '5', type: 'agent', event: 'finished', read: false, createdAt: day(2), issueId: 'gone', run: { ...run, repositoryIds: ['web', 'gone', 'api'], pulls: [{ repositoryId: 'web', number: 9 }, { repositoryId: 'api', number: 5 }] } },
        { id: '6', type: 'agent', event: 'finished', read: false, createdAt: day(3), issueId: '1', run: { ...run, follows: 4, repositoryIds: [], pulls: [{ repositoryId: 'api', number: 5 }, { repositoryId: 'web', number: 4 }] } },
      ],
    })
    const inbox = views.notifications(Date.parse(day(4)))
    assert.deepEqual(ids(inbox), ['6', '2', '4', '5', '1'])
    const [followed, comment, merged, finished] = inbox
    assert.deepEqual([comment.actor, comment.excerpt, comment.time, comment.issue], ['Agent for Ada', 'Hello', '2d', { key: 'ENG-1', title: 'Issue 1', status: 'todo' }])
    assert.deepEqual([merged.actor, merged.pullRequest], [null, { id: 'a', number: 4, title: 'Pull a', state: 'open', repository: 'acme/web' }])
    assert.deepEqual([finished.issue, finished.run.repository, finished.run.pullRequest], [null, 'acme/web, acme/api', { id: 'b', number: 5 }])
    assert.deepEqual([followed.run.repository, followed.run.pullRequest], [null, { id: 'a', number: 4 }])
    assert.ok(!('pulls' in finished.run))
  })

  test('an issue for its own page: old pull requests as they were read, and the others as the copy has them', () => {
    const { copy, views } = open({ issue: [issue('1')], repository: [repository('web')], pull: [pull('new', { issueIds: ['1'] }), pull('known', { issueIds: ['1'], state: 'merged' }), pull('unlinked')] })
    const ref = (id: string) => ({ id, repository: 'acme/web', number: 1, title: `Pull ${id}`, state: 'open', checksState: 'none' })
    const read = { id: '1', description: 'Text', activity: [{ id: 'c', type: 'commented', actor: 'Ben', isAgent: false, time: '1d', body: 'Hi', replies: [] }], linkedPullRequests: [ref('known'), ref('unlinked'), ref('old')] }
    const pending = { comments: [{ id: 'x', body: 'New', attachments: [] }, { id: 'y', body: 'Reply', attachments: [], parentId: 'c' }] }
    const shown = withDetail(views.issue('1'), read, pending, { me: 'Ada', isNew: false, isCopied: (id: string) => copy.get('pull', id) !== undefined })
    assert.deepEqual(shown.linkedPullRequests.map(({ id, state }: any) => [id, state]), [['new', 'open'], ['known', 'merged'], ['old', 'open']])
    assert.deepEqual(shown.activity.map(({ body, actor }: any) => [body, actor]), [['Hi', 'Ben'], ['New', 'Ada']])
    assert.deepEqual(shown.activity[0].replies.map(({ body }: any) => body), ['Reply'])
    // It cannot be answered before it has its real id.
    assert.deepEqual(shown.activity.map(({ isUnsaved }: any) => isUnsaved === true), [false, true])
    assert.equal(shown.description, 'Text')
    assert.equal(read.activity[0].replies.length, 0)
    const activityOf = (isNew: boolean) => withDetail(views.issue('1'), undefined, undefined, { me: 'Ada', isNew, isCopied: () => false }).activity.map(({ type, actor }: any) => [type, actor])
    assert.deepEqual([activityOf(true), activityOf(false)], [[['created', 'Ada']], []])
  })
})

describe('what is read again', () => {
  const stale = (applied: any, keyOf = (id: string) => `ENG-${id}`) => {
    const isStale = staleAfter(applied, 'ada.team', keyOf)
    const keys = [['issues', 'detail', 'ENG-1'], ['issues', 'detail', 'ENG-2'], ['issues', 'list'], ['pull-requests', 'detail', 'a'], ['pull-requests', 'files', 'a'], ['agents', 'ada.team', 'run', 'x'], ['agents', 'ben.team', 'run', 'x'], ['teams']]
    return keys.filter((key) => isStale(key)).map((key) => key.join(' '))
  }
  const rows = { issue: [issue('1'), issue('2')], repository: [repository('web')], pull: [pull('a', { issueIds: ['1'] })] }

  test('a changed issue, also one that is gone, and one that looks the same', () => {
    assert.deepEqual(stale(open(rows).copy.apply({ from: 10, to: 11, rows: { issue: [issue('1')] } })), ['issues detail ENG-1'])
    assert.deepEqual(stale(open(rows).copy.apply({ from: 10, to: 11, deleted: { issue: ['2'] } })), ['issues detail ENG-2'])
  })
  test('a changed pull request, with the issues it was and is about, and agents', () => {
    const applied = open(rows).copy.apply({ from: 10, to: 11, rows: { pull: [pull('a', { issueIds: ['2'] })] } })
    assert.deepEqual(stale(applied), ['issues detail ENG-1', 'issues detail ENG-2', 'pull-requests detail a', 'agents ada.team run x'])
    assert.deepEqual(stale(open(rows).copy.apply({ from: 10, to: 11, deleted: { repository: ['web'] } })), ['issues detail ENG-1', 'pull-requests detail a', 'agents ada.team run x'])
  })
  test('a pull request when merging it may do something else to its issues, but not for their titles', () => {
    const about = { issues: [{ id: '1' }] }
    const isStale = (change: object, data: object = about) => staleAfter(open({ ...rows, team: [team('eng')] }).copy.apply({ from: 10, to: 11, rows: change }), 'ada.team', () => undefined)(['pull-requests', 'detail', 'b'], data)
    assert.equal(isStale({ issue: [issue('1', { status: 'done' })] }), true)
    assert.equal(isStale({ issue: [issue('1', { status: 'done' })] }, { issues: [{ id: '2' }] }), false)
    assert.equal(isStale({ issue: [issue('1', { title: 'New' })] }), false)
    assert.equal(isStale({ pull: [pull('a', { issueIds: ['1'], state: 'merged' })] }), true)
    assert.equal(isStale({ team: [team('eng', { closeOnMerge: true })] }), true)
    assert.equal(isStale({ team: [team('eng', { nextIssueNumber: 9 })] }), false)
  })
  test('a first answer that is on its way when something changes is not taken for a new one', async () => {
    const client = new QueryClient()
    const answers: ((value: string) => void)[] = []
    const observer = new QueryObserver(client, { queryKey: ['agents', 'ada.team', 'run', 'x'], queryFn: () => new Promise<string>((resolve) => answers.push(resolve)), staleTime: 30_000 })
    const stop = observer.subscribe(() => {})
    const reading = readAgain(client, 'ada.team', open(rows).copy.apply({ from: 10, to: 11, touched: { run: ['x'] } }), () => undefined)
    await new Promise((resolve) => setTimeout(resolve, 5))
    answers[0]('before')
    answers[1]('after')
    await reading
    assert.deepEqual([answers.length, observer.getCurrentResult().data], [2, 'after'])
    stop()
    client.clear()
  })
  test('the session, once whoever is signed in has another role than it says', () => {
    const { copy } = open({ member: [member('ada', { role: 'member' }), member('ben', { role: 'member' })] })
    const session = (role: string) => ({ user: { id: 'ada' }, role })
    const others = copy.apply({ from: 10, to: 11, rows: { member: [member('ben', { role: 'guest' })] } })
    assert.equal(hasNewRole(others, session('member')), false)
    const own = copy.apply({ from: 11, to: 12, rows: { member: [member('ada', { role: 'guest' })] } })
    assert.deepEqual([session('member'), session('guest'), null].map((one) => hasNewRole(own, one)), [true, false, false])
    // As after a change of access, when everything is read anew.
    const all = copy.replace(everything({ member: [member('ada', { role: 'member' })] }))
    assert.deepEqual([session('member'), session('guest')].map((one) => hasNewRole(all, one)), [false, true])
  })
  test('not what a code host is asked, or the log', () => {
    const isStale = staleAfter(open(rows).copy.apply({ from: 10, to: 11, touched: { run: ['x'] } }), 'ada.team', () => undefined)
    const parts = ['run', 'issue', 'pull', 'reviews', 'log', 'protection', 'run-protection', 'unclear-push', 'settings']
    assert.deepEqual(parts.filter((part) => isStale(['agents', 'ada.team', part, 'x'])), ['run', 'issue', 'pull', 'reviews'])
  })
  test('a run', () => {
    assert.deepEqual(stale(open(rows).copy.apply({ from: 10, to: 11, touched: { run: ['x'] } })), ['agents ada.team run x'])
    assert.deepEqual(stale(open(rows).copy.apply({ from: 10, to: 11, rows: { label: [label('a')] } })), [])
  })
})

test('after any changes in any order, the copy is what the API has, and pages see the same as if they had just loaded', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const random = createRandom(seed)
    const tables: Record<string, Map<string, any>> = Object.fromEntries(Object.keys(everything().rows).filter((name) => name !== 'preferences').map((name) => [name, new Map()]))
    /** For each version, what it changed. */
    const log: { entity: string; id: string }[] = []
    const known = (entity: string) => [...tables[entity].keys()]
    const some = (entity: string) => (random.next() < 0.3 ? null : (random.one(known(entity)) ?? null))
    const several = (entity: string) => known(entity).filter(() => random.next() < 0.3)
    const make: Record<string, (id: string) => any> = {
      team: (id) => team(id, { name: `${random.below(5)}`, nextIssueNumber: random.below(50) }),
      status: (id) => status(id, { name: `${random.below(5)}`, category: random.one(['todo', 'done']), position: random.below(3) }),
      label: (id) => label(id, { name: `${random.below(5)}` }),
      member: (id) => member(id, { name: `${random.below(5)}` }),
      project: (id) => project(id, { name: `${random.below(5)}`, teamIds: several('team') }),
      issue: (id) => issue(id, {
        teamId: random.one([...known('team'), 'eng']), title: `${random.below(3)}`, status: random.one(['todo', 'done']), statusId: some('status') ?? 'none', assigneeId: some('member'), projectId: some('project'), parentId: some('issue'),
        labelIds: several('label'), createdAt: tables.issue.get(id)?.createdAt ?? day(1 + random.below(20)),
      }),
      repository: (id) => repository(id, { name: `${random.below(5)}` }),
      pull: (id) => pull(id, { repositoryId: random.one(known('repository')) ?? 'none', number: random.below(4), issueIds: several('issue'), updatedAt: day(1 + random.below(20)), state: random.one(['open', 'merged']) }),
      notification: (id) => random.next() < 0.5 ? news(id, { issueId: some('issue') ?? 'none', createdAt: day(1 + random.below(9)) }) : { id, type: 'pull_request', event: 'merged', read: false, createdAt: day(1 + random.below(9)), actor: null, pullRequestId: some('pull') ?? 'none' },
    }
    const change = () => {
      const entity = random.one(Object.keys(tables))
      const id = `${entity}${random.below(8)}`
      if (random.next() < 0.25) {
        tables[entity].delete(id)
        if (entity === 'repository') for (const [pullId, row] of tables.pull) if (row.repositoryId === id) tables.pull.delete(pullId)
      } else {
        tables[entity].set(id, make[entity](id))
      }
      log.push({ entity, id })
    }
    /** As the API answers: rows as they are now, and those that are gone. Never the pull requests of a deleted repository. */
    const changesSince = (from: number) => {
      const answer: any = { from, to: log.length, rows: {}, deleted: {} }
      for (const { entity, id } of new Map(log.slice(from).map((one) => [`${one.entity} ${one.id}`, one])).values()) {
        const row = tables[entity].get(id)
        ;((row ? answer.rows : answer.deleted)[entity] ??= []).push(row ? structuredClone(row) : id)
      }
      return answer
    }
    const all = () => everything(structuredClone(Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, [...rows.values()]]))), { version: log.length })

    for (let i = 0; i < 40; i++) change()
    const copy = createCopy()
    const views = createViews(copy)
    copy.replace(all())
    const late: any[] = []
    const now = Date.parse(day(28))
    const show = (from: any) => {
      const teams = ['team1', 'team2']
      return [
        from.issues(), ...teams.map((teamId) => from.issues({ teamId })), from.issues({ projectId: 'project1' }), from.projects(), ...teams.map((teamId) => from.projects(teamId)),
        from.teams(), from.members(), from.labels(), from.repositories(), from.pullRequests({ view: 'all', states: ['open'] }, []), from.notifications(now), ...['issue1', 'issue2', 'ENG-issue3'].map((id) => from.issue(id)),
      ]
    }
    let shown = show(views)
    for (let step = 0; step < 60; step++) {
      for (let i = random.below(4); i >= 0; i--) change()
      const answer = changesSince(Math.max(0, copy.position().version - random.below(3)))
      if (random.next() < 0.3) late.push(answer)
      else copy.apply(answer)
      if (late.length > 0 && random.next() < 0.3) copy.apply(late.splice(random.below(late.length), 1)[0])

      const fresh = createCopy()
      const scratch = createViews(fresh)
      fresh.replace(structuredClone(copy.everything()))
      const next = show(views)
      assert.deepEqual(next, show(scratch), `seed ${seed}, step ${step}`)
      next.forEach((one, index) => {
        try {
          assert.deepEqual(one, shown[index])
        } catch {
          return
        }
        assert.equal(one, shown[index], `seed ${seed}, step ${step}: number ${index} is equal to what it was, and another object`)
      })
      shown = next
    }
    copy.apply(changesSince(copy.position().version))
    const sorted = ({ rows }: any) => Object.fromEntries(Object.entries(rows).map(([name, list]: any) => [name, [...list].sort((a: any, b: any) => (a.id < b.id ? -1 : 1))]))
    assert.deepEqual(sorted(copy.everything()), sorted(all()), `seed ${seed}`)
  }
})
