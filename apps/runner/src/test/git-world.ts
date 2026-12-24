/** Test support: a code host, the clean copy a fetch would make of it, and an agent's own hostile copy. All with real git. */
import assert from 'node:assert/strict'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { type CheckLimits, type CheckRules, checkCommits } from '../git/check-commits.ts'
import { pushCommits } from '../git/push-commits.ts'
import type { AllowedPush } from '../input.ts'
import type { PublishResult } from '../runner.ts'
import type { Plan } from './git-host.mts'

export const prefix = 'sprout/spr-57-k3f9'
export const email = '11+ada@users.noreply.github.com'
export const token = 'ghu_narrowed-token-value'

type Branch = Partial<AllowedPush['branches'][number]> & { name: string; commit: string }
export type Files = Record<string, string | null>

interface GitOptions {
  input?: string | Buffer
  email?: string
}

export class GitWorld {
  readonly folder = mkdtempSync(join(tmpdir(), 'sprout-push-'))
  readonly host = join(this.folder, 'host', 'acme', 'website.git')
  readonly clean = join(this.folder, 'clean', 'acme%2Fwebsite.git')
  readonly work = join(this.folder, 'work')
  readonly checked = join(this.folder, 'checked')
  /** What the check and the push had to say, for the log. */
  log = ''
  url = ''
  /** The starting commit, which is not the first one. */
  start = ''
  older = ''
  #server: ChildProcess | null = null
  #clock = 1_790_000_000

  static async open() {
    const world = new GitWorld()
    await world.#setUp()
    return world
  }

  async #setUp() {
    for (const folder of [this.host, this.clean, this.checked]) mkdirSync(folder, { recursive: true })
    this.git(this.host, ['init', '--quiet', '--bare', '--initial-branch=main'])
    this.git(this.host, ['config', 'http.receivepack', 'true'])
    this.git(this.folder, ['clone', '--quiet', this.host, this.work])
    this.git(this.work, ['checkout', '--quiet', '-b', 'main'])
    this.older = this.commit({ 'README.md': 'one\n', '.github/workflows/ci.yaml': 'unsafe\n' }, { email: 'owner@example.com' })
    this.start = this.commit({ 'README.md': 'two\n', '.github/workflows/ci.yaml': 'safe\n' }, { email: 'owner@example.com' })
    this.git(this.work, ['push', '--quiet', this.host, 'main', `${this.older}:refs/heads/old`])
    this.git(this.host, ['tag', 'v1', 'main'])
    this.git(this.clean, ['init', '--quiet', '--bare', '--template='])
    this.fetch('main')
    this.git(this.work, ['checkout', '--quiet', '--detach'])

    const script = fileURLToPath(new URL('git-host.mts', import.meta.url))
    this.#server = spawn(process.execPath, [script, join(this.folder, 'host'), token], { stdio: ['ignore', 'pipe', 'inherit'] })
    const port = await new Promise<string>((resolve) => createInterface({ input: this.#server!.stdout! }).once('line', resolve))
    this.url = `http://127.0.0.1:${port}/acme/website.git`
  }

  close() {
    this.#server?.kill()
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }

  try(folder: string, args: string[], { input, email: committer = email }: GitOptions = {}) {
    const at = `${this.#clock++} +0000`
    return spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], {
      cwd: folder,
      input,
      maxBuffer: 500_000_000,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        ...{ GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'anyone@example.com', GIT_AUTHOR_DATE: at },
        ...{ GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: committer, GIT_COMMITTER_DATE: at },
      },
    })
  }

  git(folder: string, args: string[], options?: GitOptions) {
    const { status, stdout, stderr } = this.try(folder, args, options)
    assert.equal(status, 0, `git ${args.join(' ')}: ${stderr}`)
    return stdout.toString('latin1').trim()
  }

  /** As the fetch stage does it: exact branches of the code host, and nothing else. */
  fetch(...branches: string[]) {
    this.git(this.clean, ['fetch', '--quiet', '--no-tags', this.host, ...branches.map((name) => `+refs/heads/${name}:refs/heads/${name}`)])
    this.git(this.work, ['fetch', '--quiet', this.clean, ...branches.map((name) => `+refs/heads/${name}:refs/remotes/clean/${name}`)])
  }

  /** Commits on top of wherever the working copy is. Null deletes a file. */
  commit(files: Files, options: GitOptions = {}) {
    for (const [name, text] of Object.entries(files)) {
      const path = join(this.work, name)
      if (text === null) rmSync(path, { recursive: true, force: true })
      else {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
      }
    }
    this.git(this.work, ['add', '--all'])
    this.git(this.work, ['commit', '--quiet', '--allow-empty', '--message', 'Change something'], options)
    return this.git(this.work, ['rev-parse', 'HEAD'])
  }

  checkout(commit: string) {
    this.git(this.work, ['checkout', '--quiet', '--detach', commit])
  }

  /** Moves a branch on the code host as someone else would. */
  someoneElse(branch: string, from: string, files: Files = { 'theirs.txt': 'theirs\n' }) {
    const other = mkdtempSync(join(this.folder, 'other-'))
    this.git(other, ['clone', '--quiet', this.host, 'copy'])
    const copy = join(other, 'copy')
    this.git(copy, ['checkout', '--quiet', '--detach', from])
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(copy, name)), { recursive: true })
      writeFileSync(join(copy, name), text!)
    }
    this.git(copy, ['add', '--all'])
    this.git(copy, ['commit', '--quiet', '--message', 'Theirs'], { email: 'ben@example.com' })
    this.git(copy, ['push', '--quiet', '--force', this.host, `HEAD:refs/heads/${branch}`])
    return this.git(copy, ['rev-parse', 'HEAD'])
  }

  /** Everything the commits need that the clean copy does not have. */
  bundle(...commits: string[]) {
    const known = this.git(this.clean, ['for-each-ref', '--format=^%(objectname)']).split('\n')
    return this.bundleOf(this.pack(['--revs'], [...commits, ...known]))
  }

  pack(options: string[], lines: string[]) {
    const { status, stdout, stderr } = this.try(this.work, ['pack-objects', '--quiet', '--stdout', ...options], { input: `${lines.join('\n')}\n` })
    assert.equal(status, 0, String(stderr))
    return stdout
  }

  bundleOf(pack: Buffer, header = `# v2 git bundle\n${this.start} refs/heads/anything\n\n`) {
    const path = join(this.folder, `${randomUUID()}.bundle`)
    writeFileSync(path, header)
    appendFileSync(path, pack)
    return path
  }

  /** What the API would allow, with whatever a test wants to be different. */
  allowed(branches: Branch[], rules: Partial<AllowedPush> = {}): AllowedPush {
    return {
      repository: 'acme/website',
      url: this.url,
      prefix,
      branches: branches.map((branch) => ({ expected: null, mayRewrite: true, ...branch })),
      startingBranch: 'main',
      startingCommit: this.start,
      committerEmail: email,
      allowWorkflowChanges: false,
      token,
      ...rules,
    }
  }

  check(allowed: AllowedPush, bundle = this.bundle(...allowed.branches.map(({ commit }) => commit)), limits: Partial<CheckLimits> = {}) {
    const { url: _url, token: _token, ...rules } = allowed
    const pack = join(this.checked, `${randomUUID()}.pack`)
    const earlierPacks = readdirSync(this.checked).filter((name) => name.endsWith('.pack')).map((name) => join(this.checked, name))
    const log = (text: string) => void (this.log += text)
    const result = checkCommits({ rules: rules satisfies CheckRules, cleanCopy: this.clean, bundle, earlierPacks, pack, temp: this.#temp(), log, limits })
    assert.equal(existsSync(pack), result.result === 'checked')
    assert.deepEqual(readdirSync(this.checked).filter((name) => !name.endsWith('.pack')), [])
    return { ...result, pack }
  }

  push(allowed: AllowedPush, pack: string, commits: string[] = [], maxMs?: number): PublishResult {
    const log = (text: string) => void (this.log += text)
    return pushCommits({ allowed, commits, cleanCopy: this.clean, pack, temp: this.#temp(), log, maxMs, protocol: 'http' })
  }

  /** Both, one after the other, as for a request of the agent. */
  publish(branches: Branch[], rules?: Partial<AllowedPush>): PublishResult {
    const allowed = this.allowed(branches, rules)
    const checked = this.check(allowed)
    return checked.result === 'refused' ? { result: 'refused', reason: checked.reason } : this.push(allowed, checked.pack, checked.commits)
  }

  #temp() {
    return mkdtempSync(join(this.folder, 'temp-'))
  }

  plan(plan: Plan) {
    writeFileSync(join(this.folder, 'host', 'plan.json'), JSON.stringify(plan))
  }

  requests() {
    const file = join(this.folder, 'host', 'requests.jsonl')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { path: string; authorization: string | null })
  }

  /** Every branch and tag on the code host. */
  refs() {
    const lines = this.git(this.host, ['for-each-ref', '--format=%(refname) %(objectname)']).split('\n')
    return Object.fromEntries(lines.map((line) => line.split(' '))) as Record<string, string>
  }
}

export const reasonOf = (result: { result: string; reason?: string }) => {
  assert.equal(result.result, 'refused', JSON.stringify(result))
  return result.reason!
}