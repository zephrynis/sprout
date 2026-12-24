/**
 * The check container: no token and no network. Gets `{ request, rules }` on standard input and prints
 * a `CheckResult` as its last line. It reads /clean and /drop, and writes only to /checked.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { type CheckRules, checkCommits } from './check-commits.ts'
import { limitedLog } from './git.ts'

process.umask(0o022)
const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { request, rules } = JSON.parse(line) as { request: string; rules: CheckRules }

// Left by a check that was ended in the middle. A run has one at a time.
for (const name of readdirSync('/checked')) if (name.endsWith('.new')) rmSync(`/checked/${name}`)

const result = checkCommits({
  rules,
  cleanCopy: `/clean/${encodeURIComponent(rules.repository)}.git`,
  bundle: `/drop/${request}.bundle`,
  earlierPacks: readdirSync('/checked').filter((name) => name.endsWith('.pack')).map((name) => `/checked/${name}`),
  pack: `/checked/${request}.pack`,
  temp: mkdtempSync('/tmp/check-'),
  limits: Number(process.env.MAX_BYTES) > 0 ? { maxBytes: Number(process.env.MAX_BYTES) } : {},
  log: limitedLog(),
})
// Ends only once all of it is written.
process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0))