/**
 * The check container: no token and no network. Gets `{ request, rules }` on standard input and prints
 * a `CheckResult` as its last line. It reads /clean and /drop, and writes only to /checked.
 */
import { mkdtempSync, readdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { type CheckRules, checkCommits } from './check-commits.ts'

process.umask(0o022)
const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { request, rules } = JSON.parse(line) as { request: string; rules: CheckRules }

const result = checkCommits({
  rules,
  cleanCopy: `/clean/${encodeURIComponent(rules.repository)}.git`,
  bundle: `/drop/${request}.bundle`,
  earlierPacks: readdirSync('/checked').filter((name) => name.endsWith('.pack')).map((name) => `/checked/${name}`),
  pack: `/checked/${request}.pack`,
  temp: mkdtempSync('/tmp/check-'),
  maxBytes: Number(process.env.MAX_BYTES) || undefined,
  log: (text) => process.stderr.write(text),
})
console.log(JSON.stringify(result))
process.exit(0)