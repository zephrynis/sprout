/** Pushing with real git over HTTP: what may move, that all moves together, and what is said when it does not. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { GitWorld, prefix, reasonOf, token } from './git-world.ts'

let world: GitWorld
const one = `${prefix}/1-schema`
const two = `${prefix}/2-api`
const ref = (name: string) => `refs/heads/${name}`

beforeEach(async () => {
  world = await GitWorld.open()
})
afterEach(() => world.close())

/** The code host has exactly what it had before, but for these. */
function onlyChanged(before: Record<string, string>, changes: Record<string, string>) {
  assert.deepEqual(world.refs(), { ...before, ...Object.fromEntries(Object.entries(changes).map(([name, commit]) => [ref(name), commit])) })
}

test('creates a branch, adds to it and rewrites it, and touches nothing else', () => {
  const before = world.refs()
  const first = world.commit({ a: '1' })
  assert.deepEqual(world.publish([{ name: one, commit: first }]), {
    result: 'pushed',
    branches: [{ name: one, before: null, after: first, rewritten: false }],
  })
  onlyChanged(before, { [one]: first })

  // The clean copy never gets what was pushed. The second check knows it from the first one's pack.
  const second = world.commit({ a: '2' })
  assert.deepEqual(world.publish([{ name: one, commit: second, expected: first, mayRewrite: false }]), {
    result: 'pushed',
    branches: [{ name: one, before: first, after: second, rewritten: false }],
  })
  world.checkout(world.start)
  const other = world.commit({ a: '3' })
  assert.deepEqual(world.publish([{ name: one, commit: other, expected: second }]), {
    result: 'pushed',
    branches: [{ name: one, before: second, after: other, rewritten: true }],
  })
  onlyChanged(before, { [one]: other })
  // Nothing new is fine too.
  assert.equal(world.publish([{ name: one, commit: other, expected: other }]).result, 'pushed')
})

test('gives the token to the code host and to nobody else', () => {
  world.publish([{ name: one, commit: world.commit({ a: '1' }) }])
  const requests = world.requests()
  assert.ok(requests.some(({ path }) => path.includes('git-receive-pack')))
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64')
  assert.ok(requests.every(({ authorization }) => authorization === `Basic ${encoded}`))
  assert.ok(!world.log.includes(token) && !world.log.includes(encoded))
})

test('does not follow the code host to another address', async () => {
  const elsewhere = await GitWorld.open()
  try {
    world.plan({ when: 'list', redirect: new URL(elsewhere.url).origin })
    assert.match(reasonOf(world.publish([{ name: one, commit: world.commit({ a: '1' }) }])), /an error \(302\)/)
    assert.deepEqual(elsewhere.requests(), [])
  } finally {
    elsewhere.close()
  }
})

test('pushes nothing without a working token, or to an address that is not https', () => {
  const before = world.refs()
  const allowed = world.allowed([{ name: one, commit: world.commit({ a: '1' }) }], { token: 'ghu_ended' })
  const { pack } = world.check(allowed)
  assert.match(reasonOf(world.push(allowed, pack)), /did not accept the sign-in/)
  assert.match(reasonOf(world.push({ ...allowed, url: world.host }, pack)), /could not be reached/)
  assert.deepEqual(world.refs(), before)
})

test('refuses a branch that is already there, even at the very same commit', () => {
  const commit = world.commit({ a: '1' })
  const theirs = world.someoneElse(one, world.start)
  assert.match(reasonOf(world.publish([{ name: one, commit }])), /not where Sprout left it/)
  assert.equal(world.refs()[ref(one)], theirs)
  world.git(world.work, ['push', '--quiet', '--force', world.host, `${commit}:${ref(one)}`])
  assert.match(reasonOf(world.publish([{ name: one, commit }])), /not where Sprout left it/)
})

test('refuses a branch that moved, or is gone', () => {
  const first = world.commit({ a: '1' })
  world.publish([{ name: one, commit: first }])
  const next = { name: one, commit: world.commit({ a: '2' }), expected: first }
  const theirs = world.someoneElse(one, first)
  assert.match(reasonOf(world.publish([next])), /Sync first/)
  assert.equal(world.refs()[ref(one)], theirs)
  world.git(world.host, ['update-ref', '-d', ref(one)])
  assert.match(reasonOf(world.publish([next])), /Sync first/)
  assert.equal(world.refs()[ref(one)], undefined)
})

test('refuses the default branch, also one that became it since the last push, or if there is none', () => {
  const first = world.commit({ a: '1' })
  world.publish([{ name: one, commit: first }])
  world.checkout(world.start)
  const next = { name: one, commit: world.commit({ a: '2' }), expected: first }
  const before = world.refs()
  world.git(world.host, ['symbolic-ref', 'HEAD', ref(one)])
  assert.match(reasonOf(world.publish([next])), /1-schema is now the default branch/)
  // Together with another one, neither moves.
  assert.match(reasonOf(world.publish([next, { name: two, commit: world.commit({ b: '1' }) }])), /1-schema is now the default branch/)
  world.git(world.host, ['symbolic-ref', 'HEAD', ref('gone')])
  assert.match(reasonOf(world.publish([next])), /does not say which branch is the default one/)
  assert.deepEqual(world.refs(), before)
  world.git(world.host, ['symbolic-ref', 'HEAD', ref('main')])
  assert.equal(world.publish([next]).result, 'pushed')
})

/** Two branches that are there, and where both should go next. */
function stack() {
  const lower = world.commit({ lower: '1' })
  const upper = world.commit({ upper: '1' })
  assert.equal(world.publish([{ name: one, commit: lower }, { name: two, commit: upper }]).result, 'pushed')
  world.checkout(world.start)
  const newLower = world.commit({ lower: '2' })
  const newUpper = world.commit({ upper: '2' })
  return { lower, upper, next: [{ name: one, commit: newLower, expected: lower }, { name: two, commit: newUpper, expected: upper }], newLower, newUpper }
}

test('moves a stack together', () => {
  const { next, newLower, newUpper } = stack()
  const before = world.refs()
  assert.equal(world.publish(next).result, 'pushed')
  onlyChanged(before, { [one]: newLower, [two]: newUpper })
})

test('moves nothing if one branch moves while the push is on its way', () => {
  const { next } = stack()
  // Between Sprout's own look and git's, for the dry run and for the push: only the lease can notice.
  for (const skip of [0, 1]) {
    world.plan({ when: 'list', skip, run: [['update-ref', ref(two), world.start]] })
    const before = world.refs()
    assert.match(reasonOf(world.publish(next)), /2-api is not where Sprout left it/)
    onlyChanged(before, { [two]: world.start })
    world.git(world.host, ['update-ref', ref(two), next[1].expected])
  }
})

test('says so when the token can read and not write, and sends nothing', () => {
  const allowed = world.allowed([{ name: one, commit: world.commit({ a: '1' }) }])
  const { pack } = world.check(allowed)
  const before = world.refs()
  // As a public repository does: the first look needs no permission at all.
  for (const [status, reason] of [[403, /may not write to the repository \(403\)/], [401, /did not accept the sign-in/], [503, /an error \(503\)/]] as const) {
    world.plan({ when: 'list', status })
    assert.match(reasonOf(world.push(allowed, pack)), reason)
  }
  assert.equal(world.requests().filter(({ path }) => path.endsWith('/git-receive-pack')).length, 0)
  assert.deepEqual(world.refs(), before)
})

test('moves nothing if one branch moves after git has looked', () => {
  const { next } = stack()
  world.plan({ when: 'receive', run: [['update-ref', ref(two), world.start]] })
  const before = world.refs()
  assert.match(reasonOf(world.publish(next)), /turned the push down/)
  onlyChanged(before, { [two]: world.start })
})

test('does not take a branch for its own that someone makes at that moment', () => {
  const commit = world.commit({ a: '1' })
  world.git(world.work, ['push', '--quiet', world.host, `${commit}:refs/heads/elsewhere`])
  world.plan({ when: 'list', run: [['update-ref', ref(one), commit]] })
  assert.deepEqual(world.publish([{ name: one, commit }]), { result: 'unknown' })
})

test('moves nothing if the code host has a rule against one of them', () => {
  const { next } = stack()
  writeFileSync(join(world.host, 'hooks', 'update'), '#!/bin/sh\ncase "$1" in *2-api) echo "no: <script>" >&2; exit 1;; esac\n', { mode: 0o755 })
  const before = world.refs()
  const reason = reasonOf(world.publish(next))
  assert.match(reason, /turned the push down.+It said: hook declined$/)
  assert.ok(!reason.includes('script'))
  assert.deepEqual(world.refs(), before)
})

test('says that it does not know when the answer is lost', () => {
  const commit = world.commit({ a: '1' })
  world.plan({ when: 'receive', loseAnswer: true })
  assert.deepEqual(world.publish([{ name: one, commit }]), { result: 'unknown' })
  assert.equal(world.refs()[ref(one)], commit)
})

test('ends a push that gets no answer, and says that it does not know', () => {
  const commit = world.commit({ a: '1' })
  const allowed = world.allowed([{ name: one, commit }])
  const { pack } = world.check(allowed)
  world.plan({ when: 'receive', hang: true })
  const started = performance.now()
  assert.deepEqual(world.push(allowed, pack, [], 8000), { result: 'unknown' })
  assert.ok(performance.now() - started < 20_000)
  assert.equal(world.refs()[ref(one)], commit)
})

test('says that nothing was sent if time runs out before', () => {
  const allowed = world.allowed([{ name: one, commit: world.commit({ a: '1' }) }])
  const { pack } = world.check(allowed)
  assert.match(reasonOf(world.push(allowed, pack, [], 0)), /nothing was sent/)
  assert.deepEqual(world.requests(), [])
})

test('keeps the token out of the log when the code host repeats it', () => {
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64')
  writeFileSync(join(world.host, 'hooks', 'pre-receive'), `#!/bin/sh\necho "got ${token}" >&2\necho "header ${encoded}" >&2\nexit 1\n`, { mode: 0o755 })
  const reason = reasonOf(world.publish([{ name: one, commit: world.commit({ a: '1' }) }]))
  assert.match(world.log, /got \[hidden\]/)
  assert.match(world.log, /header \[hidden\]/)
  for (const text of [world.log, reason]) assert.ok(!text.includes(token) && !text.includes(encoded))
})

test('does not call it refused if the branch is where it was meant to go', () => {
  const commit = world.commit({ a: '1' })
  world.git(world.work, ['push', '--quiet', world.host, `${commit}:refs/heads/elsewhere`])
  world.plan({ when: 'receive', run: [['update-ref', ref(one), commit]] })
  assert.deepEqual(world.publish([{ name: one, commit }]), { result: 'unknown' })
})

test('sends a push only once', () => {
  world.plan({ when: 'receive', loseAnswer: true })
  world.publish([{ name: one, commit: world.commit({ a: '1' }) }])
  assert.equal(world.requests().filter(({ path }) => path.endsWith('/git-receive-pack')).length, 1)
})

test('works out the commits again, whatever the check handed over', () => {
  const before = world.refs()
  const allowed = world.allowed([{ name: one, commit: world.commit({ a: '1' }) }])
  const { pack } = world.check(allowed)
  const bytes = readFileSync(pack)
  bytes[bytes.length - 25] ^= 0xff
  writeFileSync(`${pack}-damaged`, bytes)
  assert.match(reasonOf(world.push(allowed, `${pack}-damaged`)), /did not arrive complete/)
  world.checkout(world.start)
  const other = world.allowed([{ name: one, commit: world.commit({ a: '2' }) }])
  assert.match(reasonOf(world.push(other, pack)), /did not arrive complete/)
  assert.match(reasonOf(world.push(allowed, pack, ['ab'.repeat(20)])), /did not arrive complete/)
  assert.match(reasonOf(world.push({ ...allowed, branches: [{ ...allowed.branches[0], name: 'main' }] }, pack)), /Only branches under/)
  assert.match(reasonOf(world.push({ ...allowed, branches: [{ ...allowed.branches[0], commit: '0'.repeat(40) }] }, pack)), /Only branches under/)
  assert.deepEqual(world.refs(), before)
})

test('refuses to rewrite what others have changed, also without the check', () => {
  const mine = world.commit({ a: '1' })
  world.publish([{ name: one, commit: mine }])
  const theirs = world.someoneElse(one, mine)
  world.fetch(one)
  world.checkout(mine)
  const allowed = world.allowed([{ name: one, commit: world.commit({ a: '2' }), expected: theirs }])
  const { pack } = world.check(allowed)
  const strict = { ...allowed, branches: [{ ...allowed.branches[0], mayRewrite: false }] }
  assert.match(reasonOf(world.push(strict, pack)), /can only be added to/)
  assert.equal(world.refs()[ref(one)], theirs)
})

test('goes only to the address it was given, whatever the settings, the files or the environment say', () => {
  const elsewhere = 'http://127.0.0.1:9/'
  const commit = world.commit({
    '.gitconfig': `[url "${elsewhere}"]\n\tinsteadOf = ${world.url}\n`,
    '.git-config/config': `[remote "origin"]\n\turl = ${elsewhere}\n`,
  })
  const allowed = world.allowed([{ name: one, commit }])
  const { pack } = world.check(allowed)
  const settings = [
    [`url.${elsewhere}.insteadOf`, world.url],
    [`url.${elsewhere}.pushInsteadOf`, world.url],
    ['remote.origin.url', elsewhere],
    ['remote.origin.pushUrl', elsewhere],
    ['http.proxy', elsewhere],
  ]
  // Not even in the clean copy, which the agent cannot write to.
  for (const folder of [world.work, world.clean]) for (const [key, value] of settings) world.git(folder, ['config', key, value])
  const config = join(world.folder, 'hostile.config')
  writeFileSync(config, `[url "${elsewhere}"]\n\tinsteadOf = ${world.url}\n`)
  const env = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_SYSTEM: config, GIT_CONFIG_PARAMETERS: `'url.${elsewhere}.insteadOf'='${world.url}'` }
  const before = world.requests().length
  Object.assign(process.env, env)
  try {
    assert.equal(world.push(allowed, pack).result, 'pushed')
  } finally {
    for (const name of Object.keys(env)) delete process.env[name]
  }
  assert.equal(world.refs()[ref(one)], commit)
  const asked = world.requests().slice(before)
  assert.ok(asked.length > 0 && asked.every(({ path }) => path.startsWith('/acme/website.git/')))
  // To show that these settings are not harmless.
  assert.notEqual(world.try(world.work, ['ls-remote', world.url]).status, 0)
  assert.equal(world.requests().length, before + asked.length)
})

test('runs nothing that the agent left in its repository or its files', () => {
  const marker = join(world.folder, 'hacked').replaceAll('\\', '/')
  const command = `touch '${marker}'`
  const commit = world.commit({
    '.gitattributes': '* filter=evil diff=evil merge=evil\n',
    '.gitconfig': `[core]\n\tfsmonitor = ${command}\n`,
    'hooks/pre-push': `#!/bin/sh\n${command}\n`,
    config: `[core]\n\tsshCommand = ${command}\n`,
  })
  const bundle = world.bundle(commit)
  for (const [key, value] of [
    ['core.fsmonitor', command],
    ['core.hooksPath', join(world.work, 'hooks').replaceAll('\\', '/')],
    ['filter.evil.clean', command],
    ['diff.evil.textconv', command],
    ['credential.helper', `!${command}`],
    [`url.http://127.0.0.1:9/.insteadOf`, world.url],
  ]) {
    world.git(world.work, ['config', key, value])
  }
  const allowed = world.allowed([{ name: one, commit }])
  const { pack } = world.check(allowed, bundle)
  assert.equal(world.push(allowed, pack).result, 'pushed')
  assert.ok(!existsSync(marker))
  // To show that these settings are not harmless.
  world.try(world.work, ['status'])
  assert.ok(existsSync(marker))
})