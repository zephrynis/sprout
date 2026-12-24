/**
 * Lists the files that differ from the commit each repository started from, once the work has
 * ended. The agent's own words are not enough, because commands change files too.
 *
 * The working files are hostile, their `.git` folder above all: its settings can name programs for
 * git to run. So git is pointed at the clean copy, and never looks at that folder. The container has
 * no network, no credential, and can change neither the working files nor the clean copy.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'

/** Enough to show. The runner cuts the list again. */
const maxFiles = 5000

const settings = {
  'core.fsmonitor': 'false',
  'core.hooksPath': '/dev/null',
  'core.untrackedCache': 'false',
  'core.autocrlf': 'false',
  'core.excludesFile': '/dev/null',
  'core.attributesFile': '/dev/null',
}

const found = readdirSync('/clean')
  .filter((name) => name.endsWith('.git'))
  .flatMap((name, i) => {
    const repository = decodeURIComponent(name.slice(0, -'.git'.length))
    const folder = `/work/${repository}`
    // Repository code could have put a link there. What it leads to is not a working copy.
    if (!existsSync(folder) || realpathSync(folder) !== folder) return [{ repository, files: [], total: 0 }]
    const env = {
      PATH: process.env.PATH,
      LC_ALL: 'C',
      HOME: '/home/run',
      GIT_DIR: `/clean/${name}`,
      GIT_WORK_TREE: folder,
      GIT_INDEX_FILE: `/tmp/index-${i}`,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_COUNT: String(Object.keys(settings).length),
      ...Object.fromEntries(Object.entries(settings).flatMap(([key, value], n) => [[`GIT_CONFIG_KEY_${n}`, key], [`GIT_CONFIG_VALUE_${n}`, value]])),
    }
    const run = (...args: string[]) => {
      const { status, stdout } = spawnSync('git', args, { cwd: folder, env, encoding: 'utf8', maxBuffer: 200_000_000, stdio: ['ignore', 'pipe', 'ignore'] })
      return { status, stdout }
    }
    const git = (...args: string[]) => {
      const { status, stdout } = run(...args)
      if (status !== 0) throw new Error(`git ${args[0]} failed`)
      return stdout.split('\0').filter(Boolean)
    }
    git('read-tree', 'HEAD')
    // Compares contents, so that a file only counts if they differ. Says with a 1 that some do.
    run('update-index', '-q', '--ignore-submodules', '--refresh')
    const files = [
      ...git('diff-files', '--name-only', '--ignore-submodules=all', '--no-ext-diff', '--no-textconv', '-z'),
      ...git('ls-files', '--others', '--exclude-standard', '-z'),
    ]
    const all = [...new Set(files)].sort()
    return [{ repository, files: all.slice(0, maxFiles), total: all.length }]
  })
console.log(JSON.stringify(found))
