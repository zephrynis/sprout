/**
 * Tools for an agent that has none of its own to read files with, and that must not run anything. They
 * run no code of the repository: they only read files, and ask git what there is.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

export interface Outcome {
  exitCode: number
  output: string
  freshBranchesOnly?: true
}

export const no = (output: string): Outcome => ({ exitCode: 1, output })

const maxFileBytes = 20_000_000

const namesLike = (pattern: string) => ['--', `:(glob)${pattern}`]

/** Everything under `root` can be read. `home` is the working copy, and where paths start. */
export function reading(root: string, home: string, maxOutput: number, env: NodeJS.ProcessEnv) {
  const tools = [
    {
      name: 'read_file',
      description: 'Reads a text file. Returns its lines with their numbers. Of a long one it returns a part, and says how to go on.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: `From ${home}, or beginning with ${root}.` },
          from: { type: 'number', description: 'The first line. 1 if left out.' },
          lines: { type: 'number', description: 'How many at most. 1000 if left out.' },
          character: { type: 'number', description: 'Where to begin in the first of these lines, to go on in a very long one. 1 if left out.' },
        },
        required: ['path'],
      },
    },
    {
      name: 'find_files',
      description: 'Lists files of the repository by name.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Such as src/**/*.ts or **/package.json. All files if left out.' },
          folder: { type: 'string', description: `Where to look. ${home} if left out.` },
        },
      },
    },
    {
      name: 'search',
      description: 'Searches the text of the files of the repository. Returns the lines that match, with their file and number.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'An extended regular expression.' },
          files: { type: 'string', description: 'Only in files with such names, for example src/**/*.ts.' },
          folder: { type: 'string', description: `Where to look. ${home} if left out.` },
          ignore_case: { type: 'boolean' },
          context: { type: 'number', description: 'How many lines around each match to show as well.' },
        },
        required: ['pattern'],
      },
    },
  ]

  /** Where this leads in the end, or null if that is outside of the root. The repository can have links to anywhere. */
  function inWork(path: string) {
    try {
      const real = realpathSync(resolve(home, path))
      return real === root || real.startsWith(`${root}/`) ? real : null
    } catch {
      return null
    }
  }

  /** The beginning, up to the end of a line. Only a first line that is too long by itself is cut, and `isCut` says so. */
  function beginning(lines: string[]) {
    let length = 0
    const end = lines.findIndex((line) => (length += line.length + 1) > maxOutput)
    if (end !== 0) return { shown: end === -1 ? lines : lines.slice(0, end), isCut: false }
    const [line] = lines
    // Not in the middle of a character that takes two places, because half of one is not valid text.
    const shown = line.slice(0, /[\uD800-\uDBFF]/.test(line[maxOutput - 1]) ? maxOutput - 1 : maxOutput)
    return { shown: [shown], isCut: shown.length < line.length }
  }

  function readFile(path: string, from: number, count: number, character: number): Outcome {
    const file = inWork(path)
    if (!file || !statSync(file).isFile()) return no('There is no such file.')
    if (statSync(file).size > maxFileBytes) return no('This file is too large to read.')
    const text = readFileSync(file, 'utf8')
    if (text.includes('\0')) return no('This is not a text file.')
    const all = text.split('\n')
    if (all.at(-1) === '') all.pop()
    const first = Math.max(Math.trunc(from), 1)
    const start = Math.max(Math.trunc(character), 1)
    const wanted = all.slice(first - 1, first - 1 + Math.max(Math.trunc(count), 1))
    const { shown, isCut } = beginning(wanted.map((line, i) => `${first + i}\t${i === 0 ? line.slice(start - 1) : line}`))
    const last = first - 1 + shown.length
    const notes: string[] = []
    if (isCut) notes.push(`[Line ${first} is cut here. Its rest begins with from ${first} and character ${start + shown[0].length - `${first}\t`.length}.]`)
    if (last < all.length) notes.push(`[The file has ${all.length} lines. Go on from ${last + 1}.]`)
    return { exitCode: 0, output: [...shown, ...notes].join('\n') }
  }

  /**
   * Asks git, which knows what belongs to the repository and does not follow its links. It is told which repository
   * that is and never looks for one itself: a folder in it can be laid out like another, whose settings name programs
   * to run. Both paths and patterns still start from `folder`.
   */
  function askGit(folder: string, ...args: string[]): Outcome {
    const where = inWork(folder)
    if (!where || !statSync(where).isDirectory()) return no('There is no such folder.')
    if (where !== home && !where.startsWith(`${home}/`)) return no('This folder is not in the repository.')
    const settings = ['--git-dir', `${home}/.git`, '--work-tree', home, '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false']
    const { status, stdout, stderr } = spawnSync('git', [...settings, ...args], { cwd: where, env, encoding: 'utf8', maxBuffer: 50_000_000, timeout: 60_000 })
    // `git grep` ends with 1 if it found nothing.
    if (status !== 0 && !(status === 1 && !stderr)) return no(stderr?.slice(0, 2000) || 'That was too much. Look for something narrower.')
    const all = stdout.split('\n').filter(Boolean)
    const { shown, isCut } = beginning(all)
    const notes: string[] = []
    if (all.length === 0) notes.push('Nothing was found.')
    if (isCut) notes.push(`[This line is cut after ${shown[0].length} characters. Its file can be read in parts.]`)
    if (shown.length < all.length) notes.push(`[${all.length - shown.length} more lines. Look for something narrower.]`)
    return { exitCode: 0, output: [...shown, ...notes].join('\n') }
  }

  function read(name: string, { path, from = 1, lines = 1000, character = 1, pattern, files, folder = home, ignore_case: ignoreCase, context = 0 }: Record<string, unknown>): Outcome {
    if (typeof folder !== 'string') return no('The folder must be text.')
    switch (name) {
      case 'read_file':
        if (typeof path !== 'string') return no('The path must be text.')
        if (typeof from !== 'number' || typeof lines !== 'number' || typeof character !== 'number') return no('From, lines and character must be numbers.')
        return readFile(path, from, lines, character)
      case 'find_files':
        if (pattern !== undefined && typeof pattern !== 'string') return no('The pattern must be text.')
        return askGit(folder, 'ls-files', ...(pattern ? namesLike(pattern) : []))
      default:
        if (typeof pattern !== 'string' || !pattern) return no('The pattern must be text.')
        if ((files !== undefined && typeof files !== 'string') || typeof context !== 'number') return no('Files must be text, and context a number.')
        return askGit(
          folder,
          ...['grep', '-n', '-I', '-E', '--no-color', '--no-textconv', `--context=${Math.min(Math.max(Math.trunc(context) || 0, 0), 20)}`],
          ...(ignoreCase === true ? ['-i'] : []),
          ...['-e', pattern, ...(files ? namesLike(files) : [])],
        )
    }
  }

  return { tools, read }
}
