/**
 * Saves a key of OpenAI's API with `codex login --with-api-key`. That reads until its input ends, and the
 * runner keeps the input of a sign-in open, so this hands over the first line. The key is never printed.
 *
 * Codex does not try the key. One that is wrong ends the first run, which then says so.
 */
import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'

console.log('Waiting for a key of the OpenAI API.')
const key = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { status } = spawnSync('codex', ['login', '--with-api-key'], { input: `${key.trim()}\n`, stdio: ['pipe', 'inherit', 'inherit'], timeout: 60_000 })
process.exit(status ?? 1)
