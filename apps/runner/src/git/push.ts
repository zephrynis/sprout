/**
 * The push container: reaches only the code host. Gets `{ request, allowed, commits }` on standard
 * input and prints a `PublishResult` as its last line. It can write to none of the folders it reads.
 */
import { mkdtempSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { AllowedPush } from '../input.ts'
import { limitedLog } from './git.ts'
import { pushCommits } from './push-commits.ts'

const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { request, allowed, commits } = JSON.parse(line) as { request: string; allowed: AllowedPush; commits: string[] }

const result = pushCommits({
  allowed,
  commits,
  cleanCopy: `/clean/${encodeURIComponent(allowed.repository)}.git`,
  pack: `/checked/${request}.pack`,
  temp: mkdtempSync('/tmp/push-'),
  // The same setting as for the check, and twice for the same reason.
  maxFileBytes: Number(process.env.MAX_BYTES) > 0 ? 2 * Number(process.env.MAX_BYTES) : undefined,
  log: limitedLog(),
})
// Ends only once all of it is written.
process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0))