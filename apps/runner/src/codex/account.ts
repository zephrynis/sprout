/**
 * Says whether someone is signed in to Codex, by asking `codex login status`. For a key of the API that
 * also names a part of it. That stops here: Sprout has no use for it.
 *
 * Codex does not say which plan it is, or when a sign-in ends: it renews that by itself.
 */
import { spawnSync } from 'node:child_process'

const { stdout, stderr } = spawnSync('codex', ['login', 'status'], { encoding: 'utf8', timeout: 50_000, maxBuffer: 100_000 })

/** What it says, by what that means. */
const answers: [RegExp, string | null][] = [
  [/^Not logged in/m, null],
  [/^Logged in using ChatGPT/m, 'ChatGPT'],
  [/^(API key configured|Logged in using an API key)/m, 'API billing'],
]
const answer = answers.find(([pattern]) => pattern.test(`${stdout}\n${stderr}`))
// Not the same as nobody being signed in: a sign-in may be there.
if (!answer) {
  console.error('Codex did not say whether anyone is signed in.')
  process.exit(1)
}
const [, kind] = answer
console.log(JSON.stringify({ signedIn: kind !== null, kind: kind ?? 'none', expiresAt: null }))
