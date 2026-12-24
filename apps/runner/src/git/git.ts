/**
 * Runs git on a repository made just now, for checking and pushing what an agent committed. Every
 * setting comes from here: nothing is read from the system, a home folder or the environment.
 */
import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readdirSync, statSync, writeFileSync } from 'node:fs'

const settings: Record<string, string> = {
  'protocol.allow': 'never',
  'http.followRedirects': 'false',
  'credential.helper': '',
  'core.hooksPath': '/dev/null',
  'core.fsmonitor': 'false',
  'core.attributesFile': '/dev/null',
  // Extra files that only make git faster. A wrong one could make it see another history.
  'core.commitGraph': 'false',
  'core.multiPackIndex': 'false',
  'submodule.recurse': 'false',
  'push.recurseSubmodules': 'no',
  'push.followTags': 'false',
  'push.gpgSign': 'false',
  'gc.auto': '0',
  'maintenance.auto': 'false',
}

const maxOutput = 64 * 1024 * 1024

export interface GitOptions {
  /** A list, because git allows a name more than once. */
  config?: [name: string, value: string][]
  /** Gets what git says about its work. That can quote what is hostile, so it is for the log only. */
  log?: (text: string) => void
  /** When all work has to be over, on the clock of `performance.now()`. Git is ended then, and not started again. */
  deadline?: number
  /** Git is ended if it writes a larger file. Not on Windows, where only the tests run. */
  maxFileBytes?: number
}

interface RunOptions {
  /** Text, or an open file. */
  input?: string | number
  /** An open file to write to. */
  output?: number
}

export class Git {
  readonly folder: string
  readonly #env: Record<string, string>
  readonly #log: (text: string) => void
  readonly #deadline: number
  readonly #maxFileBytes: number | undefined

  constructor(folder: string, { config = [], log = () => {}, deadline = Infinity, maxFileBytes }: GitOptions = {}) {
    this.folder = folder
    this.#log = log
    this.#deadline = deadline
    this.#maxFileBytes = maxFileBytes
    const all = [...Object.entries(settings), ...config]
    // On Windows, where only the tests run, nothing starts without the last three.
    const kept = ['PATH', 'HTTPS_PROXY', 'TMPDIR', 'SystemRoot', 'TEMP', 'TMP'].flatMap((name) => {
      const value = process.env[name]
      return value === undefined ? [] : [[name, value]]
    })
    this.#env = {
      ...Object.fromEntries(kept),
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      // In the environment and not among the arguments, which end up in more places.
      GIT_CONFIG_COUNT: String(all.length),
      ...Object.fromEntries(all.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
    }
  }

  /** Whatever comes of it. The status is null if git was ended, took too long or printed too much. */
  try(args: string[], { input = '', output }: RunOptions = {}) {
    const left = this.#deadline - performance.now()
    if (left <= 0) {
      this.#log(`git ${args[0]}: no time left\n`)
      return { status: null, stdout: '', stderr: '' }
    }
    let command = ['git', '--git-dir', this.folder, ...args]
    if (this.#maxFileBytes !== undefined && process.platform !== 'win32') {
      // The shell counts in blocks of 512 bytes. It gets everything as arguments, so none of it is read as code.
      command = ['sh', '-c', 'ulimit -f "$1" && shift && exec "$@"', 'sh', String(Math.ceil(this.#maxFileBytes / 512)), ...command]
    }
    const { status, stdout, stderr, error } = spawnSync(command[0], command.slice(1), {
      ...(left !== Infinity && { timeout: Math.ceil(left) }),
      cwd: this.folder,
      env: this.#env,
      maxBuffer: maxOutput,
      stdio: [typeof input === 'number' ? input : 'pipe', output ?? 'pipe', 'pipe'],
      ...(typeof input === 'string' && { input }),
    })
    const said = stderr?.toString() ?? ''
    if (said) this.#log(said)
    if (error) this.#log(`git ${args[0]}: ${error.message}\n`)
    // Byte for byte, because file names and people's names need not be valid text.
    return { status: error ? null : status, stdout: stdout?.toString('latin1') ?? '', stderr: said }
  }

  /** Throws unless it works. */
  run(args: string[], options?: RunOptions) {
    const { status, stdout } = this.try(args, options)
    if (status !== 0) throw new Error(`git ${args[0]} failed`)
    return stdout
  }

  lines(args: string[], options?: RunOptions) {
    return this.run(args, options).split('\n').filter(Boolean)
  }

  /** What each of these is, such as `commit <id>`, or null if there is no such thing. */
  objects(names: string[]): (string | null)[] {
    if (names.length === 0) return []
    const answers = this.lines(['cat-file', '--batch-check=%(objecttype) %(objectname)'], { input: `${names.join('\n')}\n` })
    if (answers.length !== names.length) throw new Error('git cat-file gave another number of answers')
    return answers.map((answer) => (/^(commit|tree|blob|tag) [0-9a-f]+$/.test(answer) ? answer : null))
  }

  hasCommits(ids: string[]) {
    return this.objects(ids).every((found, i) => found === `commit ${ids[i]}`)
  }

  /** Also true if they are the same. Both have to be there. */
  isAncestor(older: string, newer: string) {
    const { status } = this.try(['merge-base', '--is-ancestor', older, newer])
    if (status !== 0 && status !== 1) throw new Error('git merge-base failed')
    return status === 0
  }

  /** Whether moving a branch from one commit to another drops nothing. One that is not here cannot be part of the other. */
  onlyAdds(from: string, to: string) {
    return this.hasCommits([from]) && this.isAncestor(from, to)
  }

  /** Works out the ID of every object in the pack from its contents. Says no if anything is damaged or malformed. */
  importPack(file: number) {
    return this.try(['index-pack', '--stdin', '--fix-thin', '--strict'], { input: file }).status === 0
  }
}

/** A new, empty repository that can also read the objects of the clean copy, and nothing else of it. */
export function freshRepository(folder: string, cleanCopy: string, options?: GitOptions) {
  mkdirSync(folder, { recursive: true })
  const git = new Git(folder, options)
  git.run(['init', '--quiet', '--bare', '--template=', '--initial-branch=none'])
  mkdirSync(`${folder}/objects/info`, { recursive: true })
  writeFileSync(`${folder}/objects/info/alternates`, `${cleanCopy.replaceAll('\\', '/')}/objects\n`)
  return git
}

/** For the container's log, which stays on the host's disk. What git says can be as long as whoever it talks to likes. */
export function limitedLog(left = 100_000) {
  return (text: string) => {
    const part = text.slice(0, left)
    left -= part.length
    if (part) process.stderr.write(part)
  }
}

/** The size of all files in a folder and the ones below it. */
export const sizeOf = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(`${entry.parentPath}/${entry.name}`).size, 0)

export function withFile<T>(path: string, flags: string, use: (file: number) => T): T {
  const file = openSync(path, flags)
  try {
    return use(file)
  } finally {
    closeSync(file)
  }
}