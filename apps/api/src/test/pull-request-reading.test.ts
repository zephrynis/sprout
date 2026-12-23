/** Reading pull requests: the same expectations of GitHub, GitLab and Forgejo. Needs no database. */
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { ProviderClient, ProviderError } from '../connections/client.ts'
import { reviewersOf, splitDiff } from '../connections/code-host.ts'
import { findProvider } from '../connections/registry.ts'
import { type CodeHostStandIn, type Kind, startCodeHost } from './code-host.ts'
import { comment, newPullState, newSha, pull, review } from './pull-request-host.ts'

const ada = { id: 11, login: 'ada' }
const ben = { id: 12, login: 'ben' }
const bot = { id: 99, login: 'build-bot' }
const repo = { hostId: '1', name: 'acme/website' }
const longAgo = new Date(0)

for (const kind of ['github', 'gitlab', 'forgejo'] as Kind[]) {
  describe(`reading from ${kind}`, () => {
    let host: CodeHostStandIn
    let client: ProviderClient
    const code = findProvider(kind).code!

    before(async () => {
      host = await startCodeHost(kind)
      host.state.repos.push({ id: 1, name: repo.name, private: true, readers: ['ada', 'ben'] })
      const token = host.createToken(ada, kind === 'gitlab' ? ['read_api'] : [])
      client = new ProviderClient(findProvider(kind), { baseUrl: host.baseUrl, allowPrivateNetwork: true }, token)
    })
    after(() => host.stop())
    beforeEach(() => void Object.assign(host.state, newPullState()))

    test('the list has every state, newest change first, and stops at what is already known', async () => {
      const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString()
      host.state.pulls.push(
        pull({ repoId: 1, number: 1, author: ada, updated: at(1), state: 'closed', merged: true, endedBy: ben }),
        pull({ repoId: 1, number: 2, author: ada, updated: at(2), state: 'closed' }),
        pull({ repoId: 1, number: 3, author: ben, updated: at(3), draft: true, labels: ['bug'] }),
        pull({ repoId: 1, number: 4, author: ben, updated: at(4), title: 'Greet people by name' }),
      )
      const { pulls } = await code.changedPullRequests(client, repo, { since: longAgo, limit: 500 })
      assert.deepEqual(pulls!.map(({ number, state }) => [number, state]), [[4, 'open'], [3, 'draft'], [2, 'closed'], [1, 'merged']])
      assert.equal(pulls![0].title, 'Greet people by name')
      assert.deepEqual(pulls![0].author, { id: '12', name: 'ben' })
      assert.equal(pulls![0].sourceBranch, 'branch-4')
      assert.deepEqual(pulls![1].labels, ['bug'])
      assert.ok(pulls![0].url!.startsWith(host.baseUrl))

      const recent = await code.changedPullRequests(client, repo, { since: new Date(at(3)), limit: 500 })
      assert.deepEqual(recent.pulls!.map(({ number }) => number), [4, 3])
    })

    test('a long list is read page by page, up to the limit', async () => {
      for (let number = 1; number <= 120; number++) host.state.pulls.push(pull({ repoId: 1, number, author: ada }))
      const { pulls } = await code.changedPullRequests(client, repo, { since: longAgo, limit: 110 })
      assert.equal(new Set(pulls!.map(({ number }) => number)).size, 110)
    })

    test('reviewers: the latest verdict counts, and any change request wins', async () => {
      const one = pull({ repoId: 1, number: 1, author: ada, requested: [bot] })
      one.reviews.push(review(ben, 'changes_requested', one.sha))
      host.state.pulls.push(one)
      const first = await code.pullRequest(client, repo, 1)
      assert.equal(first.reviewState, 'changes_requested')
      assert.deepEqual(first.reviewers.map(({ name, state }) => [name, state]).sort(), [['ben', 'changes_requested'], ['build-bot', 'pending']])

      one.reviews = [review(ben, 'approved', one.sha)]
      assert.equal((await code.pullRequest(client, repo, 1)).reviewState, 'approved')
      one.reviews = [review(ben, 'dismissed', one.sha)]
      assert.equal((await code.pullRequest(client, repo, 1)).reviewState, 'pending')
    })

    test('the details say who ended it, and whether it merges by itself', async () => {
      host.state.pulls.push(
        pull({ repoId: 1, number: 1, author: ada, state: 'closed', merged: true, endedBy: ben }),
        pull({ repoId: 1, number: 2, author: ada, state: 'closed', endedBy: ben }),
        pull({ repoId: 1, number: 3, author: ada, autoMerge: true, body: 'Why and how' }),
      )
      const read = (number: number) => code.pullRequest(client, repo, number)
      assert.deepEqual((await read(1)).endedBy, { id: '12', name: 'ben' })
      assert.deepEqual((await read(2)).endedBy, { id: '12', name: 'ben' })
      const open = await read(3)
      assert.equal(open.autoMerge, true)
      assert.equal(open.endedBy, null)
      assert.equal(open.description, 'Why and how')
    })

    test('checks: failing beats pending beats passing', async () => {
      const one = pull({ repoId: 1, number: 1, author: ada })
      host.state.pulls.push(one)
      const state = async () => (await code.checks(client, repo, one.sha, 1)).state
      assert.equal(await state(), 'none')
      one.checks = [{ name: 'test', state: 'success' }, { name: 'deploy', state: 'success', kind: 'status' }]
      assert.equal(await state(), 'passing')
      one.checks[0].state = 'pending'
      assert.equal(await state(), 'pending')
      one.checks[1].state = 'failure'
      assert.equal(await state(), 'failing')
      const { checks } = await code.checks(client, repo, one.sha, 1)
      assert.deepEqual(checks.map(({ name }) => name).sort(), ['deploy', 'test'])
    })

    test('the conversation keeps lines, replies and what is resolved', async () => {
      const one = pull({ repoId: 1, number: 1, author: ada, body: 'Description' })
      one.comments.push(comment(ben, 'Nice'), comment(bot, 'Deployed', { bot: true }))
      one.reviews.push(review(ben, 'commented', one.sha, 'Some thoughts'))
      one.threads.push(
        { id: 't1', path: 'src/greet.ts', line: 2, side: 'new', resolved: false, outdated: false, comments: [comment(ben, 'Why?'), comment(ada, 'Because')] },
        { id: 't2', path: 'src/greet.ts', line: 2, side: 'old', resolved: true, outdated: false, comments: [comment(ben, 'Gone')] },
      )
      host.state.pulls.push(one)
      const talk = await code.conversation(client, repo, 1)
      assert.equal(talk.description, 'Description')
      assert.deepEqual(talk.comments.map(({ body }) => body), ['Nice', 'Deployed'])
      assert.deepEqual(talk.comments[0].author, { id: '12', name: 'ben' })
      const [open, done] = [talk.threads.find(({ side }) => side === 'new')!, talk.threads.find(({ side }) => side === 'old')!]
      assert.deepEqual([open.path, open.line, open.isResolved], ['src/greet.ts', 2, false])
      assert.deepEqual(open.comments.map(({ body }) => body), ['Why?', 'Because'])
      assert.equal(done.isResolved, true)
      if (kind !== 'gitlab') assert.equal(talk.reviews[0].body, 'Some thoughts')
    })

    test('files come with their changes, renames and binaries included', async () => {
      const one = pull({ repoId: 1, number: 1, author: ada })
      one.files.push(
        { path: 'docs/new name.md', previousPath: 'docs/old.md', status: 'renamed', patch: '@@ -1 +1 @@\n-old\n+new' },
        { path: 'logo.png', status: 'modified', patch: null },
        { path: 'gone.txt', status: 'removed', patch: '@@ -1 +0,0 @@\n-bye' },
      )
      host.state.pulls.push(one)
      const { files } = await code.files(client, repo, 1)
      assert.deepEqual(files.map(({ path, status, additions, deletions }) => [path, status, additions, deletions]), [
        ['src/greet.ts', 'modified', 2, 1],
        ['src/greet.test.ts', 'added', 2, 0],
        ['docs/new name.md', 'renamed', 1, 1],
        ['logo.png', 'modified', 0, 0],
        ['gone.txt', 'removed', 0, 1],
      ])
      assert.equal(files[2].previousPath, 'docs/old.md')
      assert.equal(files[3].patch, null)
      assert.ok(files[0].patch!.startsWith('@@ -1,3 +1,4 @@\n export function'))
      assert.match((await code.fileContents(client, repo, 'src/greet.ts', one.sha))!, /const name/)
      assert.equal(await code.fileContents(client, repo, 'missing.ts', one.sha), null)
    })

    test('a repository that is gone, or replaced under the same name, is a 404', async () => {
      const gone = (error: unknown) => error instanceof ProviderError && error.status === 404 && error.isAnswer
      await assert.rejects(code.repository(client, { hostId: '7', name: 'acme/nothing' }), gone)
      if (kind === 'gitlab') return // Always addressed by id.
      host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada }))
      const impostor = { hostId: '2', name: repo.name }
      await assert.rejects(code.pullRequest(client, impostor, 1), gone)
      await assert.rejects(code.changedPullRequests(client, impostor, { since: longAgo, limit: 10 }), gone)
    })
  })
}

describe('reading from GitHub only', () => {
  let host: CodeHostStandIn
  let client: ProviderClient
  const code = findProvider('github').code!
  before(async () => {
    host = await startCodeHost('github')
    host.state.repos.push({ id: 1, name: repo.name, private: true, readers: ['ada'] })
    client = new ProviderClient(findProvider('github'), { baseUrl: host.baseUrl, allowPrivateNetwork: true }, host.createToken(ada, []))
  })
  after(() => host.stop())
  beforeEach(() => void Object.assign(host.state, newPullState()))

  test('an unchanged list is recognised', async () => {
    host.state.pulls.push(pull({ repoId: 1, number: 1, author: ada }))
    const { etag } = await code.changedPullRequests(client, repo, { since: longAgo, limit: 10 })
    assert.equal((await code.changedPullRequests(client, repo, { since: longAgo, limit: 10, etag })).pulls, null)
    host.state.pulls[0].updated = new Date().toISOString()
    assert.equal((await code.changedPullRequests(client, repo, { since: longAgo, limit: 10, etag })).pulls!.length, 1)
  })

  test('checks a token may not read are unknown, never failing or passing', async () => {
    const one = pull({ repoId: 1, number: 1, author: ada, checks: [{ name: 'deploy', state: 'success', kind: 'status' }] })
    host.state.pulls.push(one)
    host.state.hideCheckRuns = true
    assert.equal((await code.checks(client, repo, one.sha, 1)).state, 'unknown')
  })
})

describe('putting reviews together', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute))
  const given = (name: string, verdict: 'approved' | 'changes_requested' | 'commented', minute: number) => ({ id: `${minute}`, author: { id: name, name }, verdict, body: '', at: at(minute) })

  test('a later comment does not take back a verdict, but a later verdict does', () => {
    assert.equal(reviewersOf([], [given('ben', 'approved', 1), given('ben', 'commented', 2)], null).reviewState, 'approved')
    assert.equal(reviewersOf([], [given('ben', 'changes_requested', 1), given('ben', 'approved', 2)], null).reviewState, 'approved')
    assert.equal(reviewersOf([], [given('ben', 'commented', 1)], null).reviewState, 'none')
  })
  test('the author\'s own comments do not make them a reviewer', () => {
    assert.deepEqual(reviewersOf([], [given('ada', 'commented', 1)], { id: 'ada', name: 'ada' }).reviewers, [])
  })
  test('someone asked again is waiting, though their change request still counts', () => {
    const result = reviewersOf([{ id: 'ben', name: 'ben' }], [given('ben', 'changes_requested', 1)], null)
    assert.equal(result.reviewers[0].state, 'pending')
    assert.equal(result.reviewState, 'changes_requested')
  })
})

test('a git diff is split into files, whatever their names and contents', () => {
  const sha = newSha()
  const files = splitDiff(
    [
      `diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"`, `index ${sha}..${sha} 100644`, '--- "a/caf\\303\\251.txt"', '+++ "b/caf\\303\\251.txt"',
      '@@ -1,2 +1,2 @@', '-diff --git a/x b/x', '+--- not a header', ' same', '\\ No newline at end of file',
      'diff --git a/empty.txt b/empty.txt', 'new file mode 100644', 'index 0000000..e69de29',
      'diff --git a/a b/a', 'deleted file mode 100644', '--- a/a', '+++ /dev/null', '@@ -1 +0,0 @@', '-x', '',
    ].join('\n'),
  )
  assert.deepEqual(files.map(({ path, status, additions, deletions }) => [path, status, additions, deletions]), [
    ['café.txt', 'modified', 1, 1],
    ['empty.txt', 'added', 0, 0],
    ['a', 'removed', 0, 1],
  ])
  assert.equal(files[1].patch, null)
})
