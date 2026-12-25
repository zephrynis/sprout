/**
 * Decides whether commits of an agent may be pushed. See docs/agents-design.md, section 6.
 *
 * The bundle is hostile: repository code can have made it. Only its objects are used, never the
 * names in it, and each of its commits has to pass, not just the last one. There is no token and no
 * network where this runs. What comes out is a new pack, which holds only what the checked commits need.
 */
import { readSync, renameSync, rmSync, statSync } from 'node:fs'
import type { AllowedPush } from '../input.ts'
import { Git, type GitOptions, freshRepository, sizeOf, withFile } from './git.ts'

/** All that checking needs to know. Where it goes and the token are left out on purpose. */
export type CheckRules = Omit<AllowedPush, 'token' | 'url'>

export type CheckResult =
  /** Every commit that is not in the clean copy, oldest last. */
  | { result: 'checked'; commits: string[] }
  /** Written for the agent. */
  | { result: 'refused'; reason: string }

export interface CheckOptions extends Pick<GitOptions, 'log'> {
  rules: CheckRules
  /** The bare repository that only fetching writes to. */
  cleanCopy: string
  bundle: string
  /** What earlier checks of this run let through. The clean copy does not have it. */
  earlierPacks: string[]
  /** Where the pack goes. Only there if the answer is `checked`. */
  pack: string
  /** An empty folder that can be thrown away afterwards. */
  temp: string
  limits?: Partial<CheckLimits>
}

/** Hostile commits can be small to send and still cost a lot to look at. Passing any of these is a refusal. */
export interface CheckLimits {
  /** The bundle, and the pack that is made of it. */
  maxBytes: number
  maxCommits: number
  /** Everything in the bundle: commits, folders and files. */
  maxObjects: number
  /** For the whole check. */
  maxMs: number
  /** What the check may need in `temp`. Looked at between steps, so one step can go over by a few files of twice `maxBytes`. */
  maxTempBytes: number
  /** The packs of a run have to stay, because later checks need them. These hold for all of them together. */
  maxKeptBytes: number
  maxKeptPacks: number
}

export const defaultLimits: CheckLimits = {
  maxBytes: 100_000_000,
  maxCommits: 5000,
  maxObjects: 200_000,
  maxMs: 5 * 60_000,
  maxTempBytes: 1_000_000_000,
  maxKeptBytes: 500_000_000,
  maxKeptPacks: 200,
}
const maxHeaderBytes = 1_000_000

class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason)
}

export function checkCommits(options: CheckOptions): CheckResult {
  const limits = { ...defaultLimits, ...options.limits }
  const deadline = performance.now() + limits.maxMs
  try {
    return { result: 'checked', commits: check(options, limits, deadline) }
  } catch (error) {
    // Whatever else it looked like, this is why.
    if (performance.now() >= deadline) return { result: 'refused', reason: 'Checking the commits took too long. Publish less at once.' }
    if (error instanceof Refusal) return { result: 'refused', reason: error.message }
    // Nothing has been sent anywhere, so whatever went wrong, the answer can be no.
    options.log?.(`${(error as Error).message}\n`)
    return { result: 'refused', reason: 'The commits could not be checked.' }
  }
}

function check({ rules, cleanCopy, bundle, earlierPacks, pack, temp, log }: CheckOptions, limits: CheckLimits, deadline: number) {
  const { maxBytes, maxCommits } = limits
  const { branches, prefix, startingCommit } = rules
  if (branches.some(({ name }) => !name.startsWith(`${prefix}/`))) refuse(`Only branches under ${prefix}/ can be published.`)
  const tooLarge = `This is more than the ${Math.floor(maxBytes / 1_000_000)} MB that can be published.`
  if (statSync(bundle).size > maxBytes) refuse(tooLarge)

  // Before any work, so that a run which has used up its room costs nothing more.
  const kept = earlierPacks.reduce((sum, earlier) => sum + statSync(earlier).size, 0)
  const noRoom = 'This run has published as much as one run can. Someone has to start a new one to go on.'
  if (earlierPacks.length >= limits.maxKeptPacks || kept >= limits.maxKeptBytes) refuse(noRoom)

  // Twice, because git adds what a pack refers to and does not contain.
  const options = { log, deadline, maxFileBytes: 2 * maxBytes }
  const checkRoom = () => {
    if (sizeOf(temp) > limits.maxTempBytes) refuse('Checking these commits needs too much space. Publish less at once.')
  }
  const git = freshRepository(`${temp}/check.git`, cleanCopy, options)
  for (const earlier of earlierPacks) {
    if (!withFile(earlier, 'r', (file) => git.importPack(file))) throw new Error('An earlier pack is damaged')
    checkRoom()
  }
  importBundle(git, bundle, limits.maxObjects)
  checkRoom()

  // What is already on the code host, as fetched. All else is new, also if an earlier push has sent it.
  const known = new Git(cleanCopy, options).lines(['for-each-ref', '--format=%(objectname)', 'refs/heads'])
  if (!git.hasCommits([startingCommit, ...known])) throw new Error('The clean copy is not complete')
  const not = [startingCommit, ...known].map((id) => `^${id}`)
  const list = (ids: string[]) => git.lines(['rev-list', '--stdin'], { input: `${ids.join('\n')}\n` })
  // For who a commit belongs to it does not matter whether it is new: a sync also fetches the run's own branches.
  const main = new Git(cleanCopy, options).lines(['for-each-ref', '--format=%(objectname)', `refs/heads/${rules.startingBranch}`])
  const inLayers = (...ids: string[]) => list([...ids, ...[startingCommit, ...main].map((id) => `^${id}`)])

  for (const { name, commit } of branches) {
    // A tag has an ID as well.
    if (!git.hasCommits([commit])) refuse(`The commit for ${name} did not arrive, or is not a commit.`)
  }
  const tips = branches.map(({ commit }) => commit)
  // Also goes through all files, and fails if one is missing.
  const everything = git.try(['rev-list', '--objects', '--quiet', '--stdin'], { input: `${[...tips, ...not].join('\n')}\n` })
  if (everything.status !== 0) refuse('Some of what the commits need did not arrive.')

  const commits = list([...tips, ...not])
  if (commits.length > maxCommits) refuse(`These are more than the ${maxCommits} commits that can be published.`)
  checkEach(git, rules, commits)
  checkFiles(git, commits)
  checkBranches(git, rules, new Set(commits), inLayers)

  const unfinished = `${pack}.new`
  try {
    withFile(unfinished, 'wx', (output) =>
      git.run(['pack-objects', '--quiet', '--revs', '--stdout', '--delta-base-offset'], { input: `${[...tips, ...not].join('\n')}\n`, output }),
    )
    const { size } = statSync(unfinished)
    if (size > maxBytes) refuse(tooLarge)
    if (kept + size > limits.maxKeptBytes) refuse(noRoom)
    // Whoever gives up on this check does so by the clock, and must not find a result later.
    if (performance.now() >= deadline) throw new Error('No time left')
    renameSync(unfinished, pack)
  } finally {
    rmSync(unfinished, { force: true })
  }
  return commits
}

/** A bundle is a few lines of text and then a pack. The text names branches, which do not matter here. */
function importBundle(git: Git, bundle: string, maxObjects: number) {
  const damaged = 'The commits arrived damaged, or contain something that git does not allow.'
  withFile(bundle, 'r', (file) => {
    const start = Buffer.alloc(maxHeaderBytes)
    const text = start.toString('latin1', 0, readSync(file, start, 0, maxHeaderBytes, 0))
    const end = text.indexOf('\n\n')
    const [version, ...lines] = text.slice(0, Math.max(end, 0)).split('\n')
    if (version !== '# v2 git bundle' || !lines.every((line) => /^-?[0-9a-f]{40}( |$)/.test(line))) refuse(damaged)
    // The pack says how many objects it has, and git refuses one that has another number.
    const pack = Buffer.alloc(12)
    if (readSync(file, pack, 0, 12, end + 2) !== 12 || pack.toString('latin1', 0, 4) !== 'PACK') refuse(damaged)
    if (pack.readUInt32BE(8) > maxObjects) refuse(`These are more than the ${maxObjects} files, folders and commits that can be published.`)
    // Moves on to where the pack starts, which is where git goes on reading.
    readSync(file, start, 0, end + 2, null)
    if (!git.importPack(file)) refuse(damaged)
  })
}

/** The rules that hold for every single commit. */
function checkEach(git: Git, { startingCommit, committerEmail, allowWorkflowChanges }: CheckRules, commits: string[]) {
  const isNew = new Set(commits)
  const isRecent = new Map<string, boolean>()
  const email = Buffer.from(committerEmail).toString('latin1')
  const details = readCommits(git, commits)
  for (const { id, parents, committer } of details) {
    const short = id.slice(0, 10)
    if (committer !== email) refuse(`Commit ${short} has another committer email. It has to be ${committerEmail}.`)
    if (parents.length === 0) refuse(`Commit ${short} is not based on the commit this work started from.`)
    for (const parent of parents) {
      if (isNew.has(parent)) continue
      if (!isRecent.has(parent)) isRecent.set(parent, git.isAncestor(startingCommit, parent))
      // An older one could bring back a workflow that has been fixed since.
      if (!isRecent.get(parent)) refuse(`Commit ${short} is based on older history than the commit this work started from.`)
    }
  }
  if (allowWorkflowChanges) return

  const all = [...new Set(details.flatMap(({ id, parents }) => [id, ...parents]))]
  // The folder above as well: something else could take its place.
  const found = git.objects(all.flatMap((id) => [`${id}:.github`, `${id}:.github/workflows`]))
  const workflows = new Map(
    all.map((id, i) => {
      const [above, folder] = [found[2 * i], found[2 * i + 1]]
      return [id, above === null || above.startsWith('tree ') ? folder : above]
    }),
  )
  for (const { id, parents } of details) {
    if (!parents.some((parent) => workflows.get(parent) === workflows.get(id))) {
      refuse(`Commit ${id.slice(0, 10)} changes .github/workflows, which this workspace does not allow. Leave those files out of every commit.`)
    }
  }
}

/**
 * Fetching refuses a repository with submodules or Git LFS, so an agent must not bring them in either:
 * nobody could fetch its branch for the next run. In any commit, compared with each of its parents.
 */
function checkFiles(git: Git, commits: string[]) {
  const output = git.run(['diff-tree', '--stdin', '-r', '-m', '--raw', '-z', '--no-renames', '--no-commit-id', '--no-ext-diff'], { input: `${commits.join('\n')}\n` })
  const parts = output.split('\0')
  const attributes = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, id] = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]$/.exec(parts[i]) ?? []
    if (mode === undefined) throw new Error('git diff-tree gave something else')
    if (mode === '160000') refuse('These commits add or change a submodule, which agents cannot work with yet.')
    if (mode !== '000000' && /(^|\/)\.gitattributes$/.test(parts[i + 1])) attributes.add(id)
  }
  if (attributes.size === 0) return
  // All of them in one text. What git prints between them cannot look like a setting.
  const settings = git.run(['cat-file', '--batch'], { input: `${[...attributes].join('\n')}\n` })
  // The same words that fetching looks for.
  if (/filter[^\S\n]*=[^\S\n]*lfs/.test(settings)) refuse('These commits use Git LFS, which agents cannot work with yet.')
}

/** From the bytes of each commit. Git's own formats would first apply the text encoding that a commit claims to have. */
function readCommits(git: Git, ids: string[]) {
  if (ids.length === 0) return []
  const output = git.run(['cat-file', '--batch'], { input: `${ids.join('\n')}\n` })
  let at = 0
  return ids.map((id) => {
    const start = output.indexOf('\n', at) + 1
    const [found, type, size] = output.slice(at, start - 1).split(' ')
    if (found !== id || type !== 'commit') throw new Error('git cat-file gave something else')
    const text = output.slice(start, start + Number(size))
    at = start + Number(size) + 1
    const headers = text.split('\n\n', 1)[0].split('\n')
    const values = (name: string) => headers.filter((line) => line.startsWith(`${name} `)).map((line) => line.slice(name.length + 1))
    const [committer, ...others] = values('committer')
    // Git has already refused a commit with several, or with another < or > in the line.
    const [, email] = /^[^<>]*<([^<>]*)> -?\d+ [+-]\d+$/.exec(committer ?? '') ?? []
    if (email === undefined || others.length > 0) refuse(`Commit ${id.slice(0, 10)} does not say who its committer is.`)
    return { id, parents: values('parent'), committer: email }
  })
}

/** The rules about where each branch may go, and how they lie on top of one another. */
function checkBranches(git: Git, { branches }: CheckRules, isNew: Set<string>, inLayers: (...ids: string[]) => string[]) {
  for (const [i, { name, commit, expected, mayRewrite, above = [] }] of branches.entries()) {
    if (commit !== expected && !isNew.has(commit)) refuse(`${name} has no commits of its own yet.`)
    if (expected && !mayRewrite && !git.onlyAdds(expected, commit)) {
      refuse(`${name} can only be added to, because someone else has changed it or an earlier run made it. Put your commits on top of what is there, and rewrite nothing.`)
    }
    for (const upper of branches.slice(i + 1)) {
      if (git.isAncestor(upper.commit, commit)) refuse(`${name} contains all of ${upper.name}, which belongs on top of it.`)
    }
    if (above.length === 0) continue
    // What the branch has already is not being moved into it now.
    const added = new Set(inLayers(commit, ...(expected && git.hasCommits([expected]) ? [`^${expected}`] : [])))
    for (const upper of above) {
      const ends = upper.base ? [upper.commit, upper.base] : [upper.commit]
      if (!git.hasCommits(ends)) refuse(`${upper.name}, which is on top of ${name}, has changed. Sync first.`)
      const layer = inLayers(upper.commit, ...(upper.base ? [`^${upper.base}`] : []))
      if (layer.some((id) => added.has(id))) refuse(`${name} contains commits of ${upper.name}, which belong on top of it.`)
    }
  }
}