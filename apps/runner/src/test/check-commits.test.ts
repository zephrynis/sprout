/** What an agent's commits must not do, each tried with real git and sent as a bundle without going through the agent. */
import assert from 'node:assert/strict'
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { RunnerError } from '../error.ts'
import { allowedPushSchema, parse } from '../input.ts'
import { Git, freshRepository, withFile } from '../git/git.ts'
import { GitWorld, email, prefix, reasonOf } from './git-world.ts'

let world: GitWorld
const one = `${prefix}/1-schema`
const two = `${prefix}/2-api`

before(async () => {
  world = await GitWorld.open()
})
after(() => world.close())
beforeEach(() => world.checkout(world.start))

const check = (commit: string, rules = {}, branch = {}) => world.check(world.allowed([{ name: one, commit, ...branch }], rules))

/** A commit made of exactly these bytes, which git itself might refuse to make. */
const rawCommit = (text: string) =>
  world.git(world.work, ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], { input: Buffer.from(text, 'latin1') })
const treeOf = (commit: string) => world.git(world.work, ['rev-parse', `${commit}^{tree}`])
/** A commit of a tree, on top of any parents. */
const commitTree = (tree: string, ...parents: string[]) =>
  world.git(world.work, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', 'Merge'])

test('lets ordinary commits through, and hands over every one of them', () => {
  const first = world.commit({ 'src/a.ts': 'a\n' })
  const second = world.commit({ 'src/a.ts': 'b\n', 'bin/run': 'x\n' })
  const checked = check(second)
  assert.equal(checked.result, 'checked', JSON.stringify(checked) + world.log)
  assert.deepEqual(checked.result === 'checked' && checked.commits.toSorted(), [first, second].toSorted())
})

test('refuses a commit with another committer, also in the middle', () => {
  world.commit({ a: '1' }, { email: 'boss@example.com' })
  const last = world.commit({ a: '2' })
  assert.match(reasonOf(check(last)), /another committer email/)
})

test('looks at the email of the committer and not at the name, which anyone can choose', () => {
  const tip = rawCommit(`tree ${treeOf(world.start)}\nparent ${world.start}\nauthor A <a@example.com> 1790000000 +0000\ncommitter The Boss <${email}> 1790000000 +0000\n\nHello\n`)
  assert.equal(check(tip).result, 'checked')
})

test('reads the committer as the code host does, whatever text encoding the commit claims', () => {
  // In UTF-7, "+AGE-" is the letter a. Git's own formats would show the allowed address.
  const disguised = email.replace('ada', '+AGE-da')
  const tip = rawCommit(
    `tree ${treeOf(world.start)}\nparent ${world.start}\nauthor A <a@example.com> 1790000000 +0000\ncommitter A <${disguised}> 1790000000 +0000\nencoding UTF-7\n\nHello\n`,
  )
  assert.match(reasonOf(check(tip)), /another committer email/)
})

test('refuses two committers in one commit', () => {
  const line = `committer A <${email}> 1790000000 +0000\n`
  const tip = rawCommit(`tree ${treeOf(world.start)}\nparent ${world.start}\nauthor A <a@example.com> 1790000000 +0000\n${line}${line.replace(email, 'boss@example.com')}\nHello\n`)
  reasonOf(check(tip))
})

test('refuses a workflow change that a later commit takes back', () => {
  world.commit({ '.github/workflows/ci.yaml': 'steal\n' })
  const last = world.commit({ '.github/workflows/ci.yaml': 'safe\n', a: '1' })
  assert.match(reasonOf(check(last)), /changes \.github\/workflows/)
  assert.equal(check(last, { allowWorkflowChanges: true }).result, 'checked')
})

test('refuses new, deleted and replaced workflows', () => {
  const added = world.commit({ '.github/workflows/new.yaml': 'steal\n' })
  assert.match(reasonOf(check(added)), /changes \.github\/workflows/)
  world.checkout(world.start)
  const deleted = world.commit({ '.github': null })
  assert.match(reasonOf(check(deleted)), /changes \.github\/workflows/)
  // A link or a file where the folder was.
  world.checkout(world.start)
  const blob = world.git(world.work, ['hash-object', '-w', '--stdin'], { input: 'elsewhere' })
  for (const mode of ['120000', '100644']) {
    const tree = world.git(world.work, ['mktree'], { input: `${mode} blob ${blob}\t.github\n` })
    assert.match(reasonOf(check(commitTree(tree, world.start))), /changes \.github\/workflows/)
  }
})

test('refuses a workflow change hidden in a merge, whose parents are both fine', () => {
  const left = world.commit({ left: '1' })
  world.checkout(world.start)
  const right = world.commit({ right: '1' })
  const evil = world.commit({ '.github/workflows/ci.yaml': 'steal\n' })
  const merge = commitTree(treeOf(evil), left, right)
  assert.match(reasonOf(check(merge)), /changes \.github\/workflows/)
})

test('lets a merge bring in workflows that the code host already has', () => {
  const mine = world.commit({ mine: '1' })
  const theirs = world.someoneElse('main', world.start, { '.github/workflows/ci.yaml': 'safer\n' })
  world.fetch('main')
  const merged = world.git(world.work, ['merge-tree', '--write-tree', mine, theirs])
  const result = check(commitTree(merged, mine, theirs))
  assert.equal(result.result, 'checked', JSON.stringify(result))
})

test('refuses history from before the starting commit', () => {
  world.checkout(world.older)
  assert.match(reasonOf(check(world.commit({ a: '1' }))), /older history/)
  world.checkout(world.start)
  const mine = world.commit({ a: '1' })
  assert.match(reasonOf(check(commitTree(treeOf(mine), mine, world.older))), /older history/)
  // Not based on anything, and brought in by a merge.
  const root = commitTree(treeOf(mine))
  assert.match(reasonOf(check(root)), /not based on/)
  assert.match(reasonOf(check(commitTree(treeOf(mine), mine, root))), /not based on/)
  assert.match(reasonOf(check(world.older)), /no commits of its own/)
  assert.match(reasonOf(check(world.start)), /no commits of its own/)
})

test('refuses tags, files, and commits that were never sent', () => {
  const mine = world.commit({ a: '1' })
  const tag = world.git(world.work, ['mktag'], { input: `object ${mine}\ntype commit\ntag v9\ntagger A <${email}> 1790000000 +0000\n\nx\n` })
  const tagged = world.bundleOf(world.pack(['--revs', '--include-tag'], [tag, `^${world.start}`]))
  assert.match(reasonOf(world.check(world.allowed([{ name: one, commit: tag }]), tagged)), /not a commit/)
  const tree = treeOf(mine)
  assert.match(reasonOf(world.check(world.allowed([{ name: one, commit: tree }]), world.bundle(mine))), /not a commit/)
  assert.match(reasonOf(world.check(world.allowed([{ name: one, commit: 'ab'.repeat(20) }]), world.bundle(mine))), /did not arrive/)
})

test('refuses branches outside the prefix, and what would delete one', () => {
  const commit = world.commit({ a: '1' })
  for (const name of ['main', 'sprout/spr-57-k3f9', 'sprout/spr-57-k3f99/1', 'sprout/spr-58-aaaa/1']) {
    assert.match(reasonOf(world.check(world.allowed([{ name, commit }]))), /Only branches under/)
  }
  // These never get as far as git.
  const names = ['main', `${prefix}/../main`, `${prefix}/a..b`, `${prefix}/a:refs/heads/main`, `${prefix}/-x`, `${prefix}/a.lock`, `${prefix}/a b`, `${prefix}/*`, `+${prefix}/a`]
  const bad = [...names.map((name) => ({ name, commit })), { name: one, commit: '0'.repeat(40) }, { name: one, commit: '' }]
  for (const branch of bad) {
    const url = 'https://git.example/acme/website.git'
    assert.throws(() => parse(allowedPushSchema, { ...world.allowed([branch]), url }), RunnerError, JSON.stringify(branch))
  }
})

test('refuses an upper layer in the branch below it', () => {
  const lower = world.commit({ lower: '1' })
  const upper = world.commit({ upper: '1' })
  const top = world.commit({ upper: '2' })
  const stack = (below: string, above: string) => world.check(world.allowed([{ name: one, commit: below }, { name: two, commit: above }]))
  assert.equal(stack(lower, upper).result, 'checked')
  assert.match(reasonOf(stack(upper, upper)), /contains all of/)
  assert.match(reasonOf(stack(top, upper)), /contains all of/)

  // The upper one is not part of the request, but Sprout knows of it. Part of it is already too much.
  const above = [{ name: two, commit: top, base: lower }]
  assert.equal(stack(lower, top).result, 'checked')
  assert.match(reasonOf(check(top, {}, { expected: lower, above })), /contains commits of/)
  assert.match(reasonOf(check(upper, {}, { expected: lower, above })), /contains commits of/)
  world.checkout(lower)
  const more = world.commit({ lower: '2' })
  assert.equal(world.check(world.allowed([{ name: one, commit: more, expected: lower, above }])).result, 'checked')
  // Without its commits nobody could tell.
  const unknown = [{ name: two, commit: 'cd'.repeat(20), base: lower }]
  assert.match(reasonOf(check(more, {}, { expected: lower, above: unknown })), /Sync first/)
})

test('refuses a new layer that takes commits from the one it goes under', () => {
  const lower = world.commit({ lower: '1' })
  const part = world.commit({ upper: '1' })
  const top = world.commit({ upper: '2' })
  const above = [{ name: two, commit: top, base: lower }]
  const insert = (commit: string, upper: string) =>
    world.check(world.allowed([{ name: one, commit: lower, expected: null }, { name: `${prefix}/between`, commit, above }, { name: two, commit: upper, expected: top }]))
  // As it was published before.
  assert.equal(world.check(world.allowed([{ name: one, commit: lower }, { name: two, commit: top }])).result, 'checked')
  assert.match(reasonOf(insert(part, top)), /contains commits of/)
  world.checkout(lower)
  const between = world.commit({ between: '1' })
  assert.equal(insert(between, world.commit({ upper: '2' })).result, 'checked')
})

test('knows the commits of an upper layer also after they were fetched', async () => {
  const other = await GitWorld.open()
  try {
    const lower = other.commit({ lower: '1' })
    const upper = other.commit({ upper: '1' })
    other.git(other.work, ['push', '--quiet', other.host, `${lower}:refs/heads/${one}`, `${upper}:refs/heads/${two}`])
    other.fetch(one, two)
    const above = [{ name: two, commit: upper, base: lower }]
    const publish = (commit: string, expected = lower, layers = above) => other.check(other.allowed([{ name: one, commit, expected, above: layers }]))
    assert.match(reasonOf(publish(other.commit({ lower: '2' }))), /contains commits of/)

    // What main has belongs to no layer, also if the upper one had it first.
    const theirs = other.someoneElse('main', other.start)
    other.fetch('main')
    const merge = (commit: string) => {
      const tree = other.git(other.work, ['merge-tree', '--write-tree', commit, theirs])
      return other.git(other.work, ['commit-tree', tree, '-p', commit, '-p', theirs, '-m', 'Merge'])
    }
    const merged = [{ name: two, commit: merge(upper), base: lower }]
    assert.equal(other.check(other.allowed([{ name: two, commit: merged[0].commit, expected: upper }])).result, 'checked')
    assert.equal(publish(merge(lower), lower, merged).result, 'checked')

    // A person has put the upper one into the lower one already, so going on from there moves nothing.
    other.checkout(upper)
    assert.equal(publish(other.commit({ lower: '3' }), upper).result, 'checked')
  } finally {
    other.close()
  }
})

test('lets a branch that others have changed only grow', () => {
  const mine = world.commit({ mine: '1' })
  world.git(world.work, ['push', '--quiet', world.host, `${mine}:refs/heads/${one}`])
  const theirs = world.someoneElse(one, mine)
  world.fetch(one)
  const shared = { expected: theirs, mayRewrite: false }
  world.checkout(mine)
  const other = world.commit({ mine: '2' })
  assert.match(reasonOf(check(other, {}, shared)), /can only be added to/)
  world.checkout(theirs)
  // Their commit has another committer, which is fine: the code host had it first.
  assert.equal(check(world.commit({ mine: '2' }), {}, shared).result, 'checked')
  // One that never arrived cannot be part of anything.
  assert.match(reasonOf(check(other, {}, { expected: 'ef'.repeat(20), mayRewrite: false })), /can only be added to/)
})

test('lets a run go on with the branch of an earlier one, and merge what is new on main', async () => {
  const other = await GitWorld.open()
  try {
    const earlier = other.commit({ work: '1' })
    other.git(other.work, ['push', '--quiet', other.host, `${earlier}:refs/heads/${one}`])
    const theirs = other.someoneElse(one, earlier)
    const main = other.someoneElse('main', other.start, { 'news.txt': 'new\n' })
    // As a run that goes on fetches it: the branch with everything on it, and main as it is by now.
    other.fetch(one, 'main')
    const check = (commit: string) => other.check(other.allowed([{ name: one, commit, expected: theirs, mayRewrite: false }]))
    other.checkout(theirs)
    const next = other.commit({ work: '2' })
    assert.equal(check(next).result, 'checked')
    const tree = other.git(other.work, ['merge-tree', '--write-tree', next, main])
    assert.equal(check(other.git(other.work, ['commit-tree', tree, '-p', next, '-p', main, '-m', 'Merge main'])).result, 'checked')
    // The same work, put on top of main instead.
    other.checkout(main)
    assert.match(reasonOf(check(other.commit({ work: '2' }))), /can only be added to/)
  } finally {
    other.close()
  }
})

test('refuses more than the set size, as sent and as it would be pushed', () => {
  const noise = Buffer.from(Array.from({ length: 60_000 }, (_, i) => (i * 7919 + ((i * i) >> 3)) & 255)).toString('base64')
  const large = world.commit({ noise })
  const allowed = world.allowed([{ name: one, commit: large }])
  assert.match(reasonOf(world.check(allowed, undefined, { maxBytes: 1000 })), /more than the/)
  world.commit({ a: '1' })
  const last = world.commit({ a: '2' })
  assert.match(reasonOf(world.check(world.allowed([{ name: one, commit: last }]), undefined, { maxCommits: 2 })), /more than the 2 commits/)
})

test('ends a check that takes too long, and leaves nothing behind', () => {
  const commit = world.commit({ a: '1' })
  const allowed = world.allowed([{ name: one, commit }])
  const bundle = world.bundle(commit)
  const started = performance.now()
  // In the middle of starting git, and before anything at all.
  for (const maxMs of [30, 0]) assert.match(reasonOf(world.check(allowed, bundle, { maxMs })), /took too long/)
  assert.ok(performance.now() - started < 5000)
  assert.equal(world.check(allowed, bundle).result, 'checked')
})

test('ends git while it unpacks what is small to send and large to read', () => {
  // A quarter of a gigabyte of nothing, in about 250 kB.
  const path = join(world.work, 'zeros')
  writeFileSync(path, Buffer.alloc(256_000_000))
  const blob = world.git(world.work, ['hash-object', '-w', 'zeros'])
  rmSync(path)
  const tree = world.git(world.work, ['mktree'], { input: `100644 blob ${blob}\tzeros\n` })
  const commit = commitTree(tree, world.start)
  const bundle = world.bundle(commit)
  assert.ok(statSync(bundle).size < 2_000_000)
  // The pack alone, without the text before it.
  const pack = join(world.folder, 'zeros.pack')
  const whole = readFileSync(bundle)
  writeFileSync(pack, whole.subarray(whole.indexOf('\n\n') + 2))
  const unpack = (name: string, share: number) => {
    const { folder } = freshRepository(join(world.folder, name), world.clean)
    const started = performance.now()
    const isDone = withFile(pack, 'r', (file) => new Git(folder, { deadline: started + share }).importPack(file))
    return { isDone, took: performance.now() - started }
  }
  const all = unpack('zeros-1.git', Infinity)
  assert.ok(all.isDone)
  const part = unpack('zeros-2.git', all.took / 3)
  assert.ok(!part.isDone && part.took < all.took, `${part.took} of ${all.took} ms`)
})

test('refuses too many objects before git reads them', () => {
  const commit = world.commit(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`many/${i}`, String(i)])))
  const allowed = world.allowed([{ name: one, commit }])
  assert.match(reasonOf(world.check(allowed, undefined, { maxObjects: 20 })), /more than the 20 files/)
  assert.equal(world.check(allowed, undefined, { maxObjects: 30 }).result, 'checked')
})

/** Text that does not get smaller. */
const noise = (length: number, seed: number) => {
  let state = seed
  return Buffer.from(Array.from({ length }, () => (state = (state * 48_271) % 2_147_483_647) & 255)).toString('base64')
}

test('limits the space it works in', () => {
  const commit = world.commit({ noise: noise(100_000, 1) })
  const allowed = world.allowed([{ name: one, commit }])
  assert.match(reasonOf(world.check(allowed, undefined, { maxTempBytes: 50_000 })), /too much space/)
})

test('ends git when it writes a larger file than it may', { skip: process.platform === 'win32' && 'needs ulimit' }, () => {
  // The change is small, but git adds the whole old file to the pack that it completes.
  const large = noise(400_000, 2)
  const before = world.commit({ large })
  world.git(world.work, ['push', '--quiet', world.host, `${before}:refs/heads/large`])
  world.fetch('large')
  const commit = world.commit({ large: `${large}more\n` })
  const thin = world.bundleOf(world.pack(['--revs', '--thin'], [commit, `^${before}`]))
  assert.ok(statSync(thin).size < 50_000)
  const allowed = world.allowed([{ name: one, commit }])
  assert.match(reasonOf(world.check(allowed, thin, { maxBytes: 100_000 })), /damaged/)
  assert.equal(world.check(allowed, thin).result, 'checked')
})

test('keeps only so many packs of a run, and only so much in them', async () => {
  const other = await GitWorld.open()
  try {
    const publish = (text: string, limits: object) => other.check(other.allowed([{ name: one, commit: other.commit({ a: text }) }]), undefined, limits)
    assert.equal(publish('1', { maxKeptPacks: 2 }).result, 'checked')
    assert.equal(publish('2', { maxKeptPacks: 2 }).result, 'checked')
    assert.match(reasonOf(publish('3', { maxKeptPacks: 2 })), /as much as one run can/)
    // The ones there are small enough, and the new one is not.
    assert.match(reasonOf(publish(noise(50_000, 3), { maxKeptBytes: 20_000 })), /as much as one run can/)
    assert.match(reasonOf(publish('4', { maxKeptBytes: 100 })), /as much as one run can/)
    assert.equal(publish('5', {}).result, 'checked')
  } finally {
    other.close()
  }
})

test('refuses submodules and Git LFS, as fetching does, in any commit', () => {
  const gitlink = world.git(world.work, ['mktree'], { input: `160000 commit ${world.start}\tlib\n` })
  const withSubmodule = commitTree(gitlink, world.start)
  const rules = { allowWorkflowChanges: true }
  assert.match(reasonOf(check(withSubmodule, rules)), /submodule/)
  assert.match(reasonOf(check(commitTree(treeOf(world.start), withSubmodule), rules)), /submodule/)

  world.commit({ 'assets/.gitattributes': '*.bin filter = lfs diff=lfs -text\n' })
  assert.match(reasonOf(check(world.commit({ 'assets/.gitattributes': null }))), /Git LFS/)
  world.checkout(world.start)
  // Only talking about it is fine, and so are other attributes.
  assert.equal(check(world.commit({ '.gitattributes': '* text=auto\n', 'README.md': 'filter=lfs\n' })).result, 'checked')
})

test('refuses damaged and unusual bundles', () => {
  const commit = world.commit({ a: 'some text\n', b: 'other text\n' })
  const allowed = world.allowed([{ name: one, commit }])
  const whole = readFileSync(world.bundle(commit))
  const start = whole.indexOf('\n\n') + 2
  const pack = whole.subarray(start)
  const flipped = Buffer.from(pack)
  flipped[flipped.length - 30] ^= 0xff
  const bundles = [
    world.bundleOf(pack.subarray(0, pack.length - 25)),
    world.bundleOf(flipped),
    world.bundleOf(Buffer.alloc(0)),
    world.bundleOf(Buffer.from('nothing like a pack')),
    world.bundleOf(pack, ''),
    world.bundleOf(pack, '# v3 git bundle\n@filter=blob:none\n\n'),
    world.bundleOf(pack, '# v2 git bundle\nupload-pack = touch hacked\n\n'),
    world.bundleOf(pack, `# v2 git bundle\n${'x'.repeat(2_000_000)}`),
  ]
  for (const bundle of bundles) assert.match(reasonOf(world.check(allowed, bundle)), /damaged/)
  // Without one of the files, everything in the pack is whole and it is still not enough.
  const objects = [commit, treeOf(commit), world.git(world.work, ['rev-parse', `${commit}:a`])]
  assert.match(reasonOf(world.check(allowed, world.bundleOf(world.pack([], objects)))), /damaged|did not arrive/)
  // Names in the bundle mean nothing.
  const names = `# v2 git bundle\n${commit} refs/heads/main\n${commit} refs/tags/v1\n${commit} ../../config\n\n`
  assert.equal(world.check(allowed, world.bundleOf(pack, names)).result, 'checked')
})

test('refuses files made to trick git', () => {
  const blob = world.git(world.work, ['hash-object', '-w', '--stdin'], { input: '[core]\n\tfsmonitor = touch hacked\n' })
  const tree = (name: string, mode = '100644', id = blob) => {
    const bytes = Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')])
    return world.git(world.work, ['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'], { input: bytes })
  }
  const modules = world.git(world.work, ['hash-object', '-w', '--stdin'], { input: '[submodule "x"]\n\tpath = x\n\turl = -u./hacked\n' })
  const trees = [tree('.git', '40000', tree('config')), tree('..', '40000', tree('x')), tree('a/b'), tree('.GIT'), tree('.gitmodules', '120000'), tree('.gitmodules', '100644', modules)]
  for (const made of trees) {
    const commit = rawCommit(`tree ${made}\nparent ${world.start}\nauthor A <a@example.com> 1790000000 +0000\ncommitter A <${email}> 1790000000 +0000\n\nHello\n`)
    const ids = world.git(world.work, ['ls-tree', '-r', '-t', '--format=%(objectname)', made]).split('\n')
    const bundle = world.bundleOf(world.pack([], [...new Set([commit, made, ...ids])]))
    assert.match(reasonOf(world.check(world.allowed([{ name: one, commit }]), bundle)), /damaged/, made)
  }
})

test('says no if something else goes wrong', () => {
  const commit = world.commit({ a: '1' })
  const allowed = world.allowed([{ name: one, commit }], { startingCommit: 'ab'.repeat(20) })
  assert.equal(reasonOf(world.check(allowed)), 'The commits could not be checked.')
  assert.equal(reasonOf(world.check(world.allowed([{ name: one, commit }]), join(world.folder, 'missing'))), 'The commits could not be checked.')
  writeFileSync(join(world.checked, 'broken.pack'), 'broken')
  assert.equal(reasonOf(check(commit)), 'The commits could not be checked.')
  rmSync(join(world.checked, 'broken.pack'))
  assert.equal(check(commit).result, 'checked')
})