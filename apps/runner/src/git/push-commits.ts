/**
 * Pushes commits that have been checked. This is the only place that has a token which can write, so
 * it takes as little as possible from elsewhere: exact commits and full branch names from the API,
 * the objects of the clean copy, and one pack, whose object IDs it works out again itself.
 *
 * Either every branch moves from exactly where the API saw it, or none does.
 */
import type { AllowedPush } from '../input.ts'
import type { PublishResult } from '../runner.ts'
import { type GitOptions, freshRepository, withFile } from './git.ts'

export interface PushOptions extends Pick<GitOptions, 'log'> {
  allowed: AllowedPush
  /** What the check let through. */
  commits: string[]
  cleanCopy: string
  pack: string
  /** An empty folder that can be thrown away afterwards. */
  temp: string
  /** For everything, the code host's answers included. */
  maxMs?: number
  /** For one file in `temp`. The check has limited the pack, and git may add to it what it refers to. */
  maxFileBytes?: number
  /** Only the tests use another. */
  protocol?: 'https' | 'http'
}

const refused = (reason: string): PublishResult => ({ result: 'refused', reason })

const defaultMaxMs = 5 * 60_000

/** Why the code host could not be asked, from what git says. In words of our own, but for the status. */
function whyNoAnswer(stderr: string) {
  if (/CONNECT tunnel failed/.test(stderr)) return 'The gateway of this run did not let git reach the code host.'
  const status = /The requested URL returned error: (\d{3})/.exec(stderr)?.[1]
  // Git asks for a password when it gets a 401.
  if (status === '401' || /could not read (Username|Password)|Authentication failed/.test(stderr)) return 'The code host did not accept the sign-in that was made for this push.'
  if (status === '403') return 'The code host says that the sign-in made for this push may not write to the repository (403).'
  if (status) return `The code host answered git with an error (${status}).`
  return 'The repository could not be reached.'
}

export function pushCommits(options: PushOptions): PublishResult {
  const { allowed, commits, cleanCopy, pack, temp, protocol = 'https' } = options
  const { url, token, prefix, branches } = allowed
  const credentials = Buffer.from(`x-access-token:${token}`).toString('base64')
  // Git passes on what the code host says, and that can repeat the request.
  const hide = (text: string) => text.replaceAll(token, '[hidden]').replaceAll(credentials, '[hidden]')
  const log = (text: string) => options.log?.(hide(text))
  const deadline = performance.now() + (options.maxMs ?? defaultMaxMs)
  if (branches.length === 0 || branches.some(({ name, commit }) => !name.startsWith(`${prefix}/`) || /^0*$/.test(commit))) {
    return refused(`Only branches under ${prefix}/ can be published.`)
  }
  const gitOptions: GitOptions = {
    log,
    deadline,
    maxFileBytes: options.maxFileBytes ?? 200_000_000,
    config: [
      [`protocol.${protocol}.allow`, 'always'],
      // The user name is what GitHub expects with an app's token.
      [`http.${url}.extraHeader`, `Authorization: Basic ${credentials}`],
      // When a connection that is used again breaks off, curl sends the whole push a second time without
      // a word. The host then refuses the second, although the first has moved the branches. The name has
      // to be the same as above, or git would leave this one out.
      [`http.${url}.extraHeader`, 'Connection: close'],
      ['http.version', 'HTTP/1.1'],
    ],
  }
  const prepare = () => {
    const git = freshRepository(`${temp}/push.git`, cleanCopy, gitOptions)
    if (!withFile(pack, 'r', (file) => git.importPack(file)) || !git.hasCommits([...branches.map(({ commit }) => commit), ...commits])) return null
    const moves = branches.map(({ name, commit, expected, mayRewrite }) => {
      const rewritten = expected !== null && !git.onlyAdds(expected, commit)
      return { ref: `refs/heads/${name}`, name, commit, expected, rewritten, isAllowed: mayRewrite || !rewritten }
    })
    return { git, moves }
  }
  let prepared: ReturnType<typeof prepare>
  try {
    prepared = prepare()
  } catch (error) {
    // Nothing has been sent yet, so this is a refusal and not an unknown outcome.
    log(`${(error as Error).message}\n`)
    return refused('The push could not be prepared, so nothing was sent.')
  }
  if (!prepared) return refused('The checked commits did not arrive complete.')
  const { git, moves } = prepared
  const notAllowed = moves.find(({ isAllowed }) => !isAllowed)
  if (notAllowed) return refused(`${notAllowed.name} can only be added to.`)

  let said = ''
  // Git calls a branch that is already at the new commit up to date, wherever it was meant to be before.
  // One that someone else has just made there would then pass for the run's own.
  const look = () => {
    const { status, stdout, stderr } = git.try(['ls-remote', '--quiet', '--symref', '--end-of-options', url, 'HEAD', ...moves.map(({ ref }) => ref)])
    said = stderr
    if (status !== 0) return null
    const lines = stdout.split('\n')
    return {
      refs: new Map(lines.filter((line) => !line.startsWith('ref: ')).map((line) => line.split('\t').reverse() as [string, string])),
      /** The full name of the default branch. */
      main: lines.map((line) => /^ref: (refs\/heads\/.+)\tHEAD$/.exec(line)?.[1]).find(Boolean),
    }
  }
  const now = look()
  if (!now) return refused(`${whyNoAnswer(said)} Nothing was sent.`)
  // The API has looked at this too, but the check comes in between and can take minutes.
  if (!now.main) return refused('The code host does not say which branch is the default one. Nothing was sent.')
  const promoted = moves.find(({ ref }) => ref === now.main)
  if (promoted) return refused(`${promoted.name} is now the default branch of the repository. Agents never push to that one.`)
  const moved = moves.find(({ ref, expected }) => (now.refs.get(ref) ?? null) !== expected)
  if (moved) return refused(`${moved.name} is not where Sprout left it. Sync first.`)

  const pushWith = (...more: string[]) =>
    git.try([
      'push',
      ...more,
      '--porcelain',
      '--atomic',
      '--no-verify',
      // Nothing after the colon: it must not exist yet.
      ...moves.map(({ ref, expected }) => `--force-with-lease=${ref}:${expected ?? ''}`),
      '--end-of-options',
      url,
      ...moves.map(({ ref, commit }) => `${commit}:${ref}`),
    ])
  // Anyone can read a public repository, so that the look above worked says nothing about writing. This asks
  // for it and sends nothing. If the push itself failed in this way, nobody could say what became of it.
  const trial = pushWith('--dry-run')
  if (trial.status !== 0) {
    if (trial.stderr.includes('does not support --atomic')) return refused('The code host cannot move several branches together, so nothing was pushed.')
    const stale = moves.find(({ ref }) => trial.stdout.split('\n').some((line) => line.includes(`:${ref}\t`) && line.includes('(stale info)')))
    return refused(stale ? `${stale.name} is not where Sprout left it. Sync first.` : `${whyNoAnswer(trial.stderr)} Nothing was sent.`)
  }

  const push = pushWith()
  const answers = new Map(
    push.stdout.split('\n').flatMap((line) => {
      const [flag, refs, summary] = line.split('\t')
      return summary === undefined ? [] : [[refs.slice(refs.indexOf(':') + 1), { flag, summary }] as const]
    }),
  )
  const all = moves.map((move) => ({ ...move, ...answers.get(move.ref) }))
  // With --atomic one refusal stands for all. A lost connection is reported in the same way, but proves nothing.
  if (push.status !== 0 && all.every(({ flag, summary }) => flag === '!' && /^\[(remote )?rejected\]/.test(summary ?? ''))) {
    // Unless one is where it was meant to go. Then this may be the answer to a second try.
    const later = look()
    if (!later || moves.some(({ ref, commit, expected }) => commit !== expected && later.refs.get(ref) === commit)) return { result: 'unknown' }
    const stale = all.find(({ summary }) => summary?.includes('(stale info)'))
    if (stale) return refused(`${stale.name} is not where Sprout left it. Sync first.`)
    // Such as "push declined due to repository rule violations". It comes from outside, so it is kept short and plain.
    const why = all.map(({ summary }) => /^\[remote rejected\] \((.+)\)$/.exec(summary ?? '')?.[1]).find((one) => one && !/atomic/.test(one))
    const plain = why && hide(why).replace(/[^\w .,:;/'`()[\]@+-]+/g, ' ').trim().slice(0, 200)
    return refused(`The code host turned the push down, for example because of a rule of the repository.${plain ? ` It said: ${plain}` : ''}`)
  }
  const isDone = push.status === 0 && all.every(({ flag, commit, expected }) => (flag === '=' ? commit === expected : flag !== undefined && ' +*'.includes(flag)))
  if (!isDone) return { result: 'unknown' }
  return {
    result: 'pushed',
    branches: moves.map(({ name, expected, commit, rewritten }) => ({ name, before: expected, after: commit, rewritten })),
  }
}