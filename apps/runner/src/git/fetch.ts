/**
 * Fetches a repository into /clean, with a token that can read it. Everything that comes from the
 * code host is hostile. Git only stores it here: nothing is checked out, and no setting or hook
 * comes from anywhere but this file.
 *
 * Gets a `FetchInput` on standard input and prints its result as the last line. What it says is
 * shown to people, so it never repeats what git or the code host said.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { FetchInput } from '../input.ts'

process.umask(0o022)

const settings: Record<string, string> = {
  // Only https, and only to the address in the input. Other hosts would not get the token either.
  'protocol.allow': 'never',
  'protocol.https.allow': 'always',
  'http.followRedirects': 'false',
  'credential.helper': '',
  'core.hooksPath': '/dev/null',
  'core.fsmonitor': 'false',
  'submodule.recurse': 'false',
  'fetch.recurseSubmodules': 'false',
  // Refuses damaged objects, and names and links made to trick git.
  'fetch.fsckObjects': 'true',
  // Mistakes of old programs that many honest histories contain.
  'fetch.fsck.badTimezone': 'ignore',
  'fetch.fsck.missingSpaceBeforeDate': 'ignore',
  'fetch.fsck.zeroPaddedFilemode': 'ignore',
  // One file, whose size the container limits. See `maxRepositoryBytes`.
  'fetch.unpackLimit': '1',
  // The working copy uses these objects, so none may ever go away.
  'gc.auto': '0',
  'maintenance.auto': 'false',
}

const finish = (result: { ok: true } | { ok: false; message: string }): never => {
  console.log(JSON.stringify(result))
  process.exit(result.ok ? 0 : 1)
}

const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { repository, url, branches, token } = JSON.parse(line) as FetchInput

const { HOME, PATH, HTTPS_PROXY, MAX_BYTES } = process.env
const all = {
  ...settings,
  // The user name is GitHub's for an app's token. The other hosts accept any.
  [`http.${url}.extraHeader`]: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
}
// In the environment and not among the arguments, which end up in more places.
const env = Object.fromEntries(
  Object.entries({
    ...{ HOME, PATH, HTTPS_PROXY },
    ...{ LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    GIT_CONFIG_COUNT: String(Object.keys(all).length),
    ...Object.fromEntries(Object.entries(all).flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  }).filter(([, value]) => value !== undefined),
)
/** What git prints goes to the log, where the runner limits it. */
const git = (folder: string, ...args: string[]) =>
  spawnSync('git', ['--git-dir', folder, ...args], { cwd: '/', env, stdio: ['ignore', 'ignore', 'inherit'] }).status

const target = `/clean/${encodeURIComponent(repository)}.git`
// Made under another name first, so that one that was not finished is never taken for the real one.
const isNew = !existsSync(target)
const folder = isNew ? '/clean/new' : target
if (isNew) {
  rmSync(folder, { recursive: true, force: true })
  if (git(folder, 'init', '--quiet', '--bare', '--template=', `--initial-branch=${branches[0].name}`) !== 0) {
    finish({ ok: false, message: `Could not make room for ${repository}.` })
  }
}

// The exact commits, wherever the branches are by now.
const wanted = branches.map(({ name, commit }) => `+${commit}:refs/heads/${name}`)
const options = ['--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance', '--update-head-ok']
if (git(folder, 'fetch', ...options, '--end-of-options', url, ...wanted) !== 0) {
  // The container may not write a file larger than this, so what is left of the pack is just as large.
  const packs = `${folder}/objects/pack`
  if (existsSync(packs) && readdirSync(packs).some((name) => statSync(`${packs}/${name}`).size >= Number(MAX_BYTES))) {
    finish({ ok: false, message: `${repository} is too large for agents here.` })
  }
  finish({ ok: false, message: `Could not fetch ${branches.map(({ name }) => name).join(', ')} of ${repository}.` })
}

for (const { commit } of branches) {
  const list = spawnSync('git', ['--git-dir', folder, 'ls-tree', '-r', '--format=%(objectmode)', commit], { env, encoding: 'utf8', maxBuffer: 200_000_000 })
  if (list.status !== 0) finish({ ok: false, message: `Could not read the files of ${repository}.` })
  if (/^160000$/m.test(list.stdout)) finish({ ok: false, message: `${repository} has submodules, which agents cannot work with yet.` })
  const lfs = git(folder, 'grep', '--quiet', '-E', 'filter[[:space:]]*=[[:space:]]*lfs', commit, '--', ':(glob)**/.gitattributes')
  if (lfs === 0) finish({ ok: false, message: `${repository} uses Git LFS, which agents cannot work with yet.` })
  if (lfs !== 1) finish({ ok: false, message: `Could not read the files of ${repository}.` })
}

if (isNew) renameSync(folder, target)
finish({ ok: true })
