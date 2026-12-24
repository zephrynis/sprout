/**
 * Deletes what Claude Code left beside the sign-in: it keeps settings and records there, which can
 * quote private code and would reach the next run. Runs before and after each run.
 */
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'

const folder = '/claude'
const credentials = '.credentials.json'
/** Holds who is signed in, and the key for API billing, among much else. */
const state = '.claude.json'
const kept = ['oauthAccount', 'primaryApiKey', 'userID', 'machineID', 'hasCompletedOnboarding']

for (const name of readdirSync(folder)) {
  if (name !== credentials && name !== state) rmSync(`${folder}/${name}`, { recursive: true, force: true })
}

let all: Record<string, unknown> | null = null
try {
  all = JSON.parse(readFileSync(`${folder}/${state}`, 'utf8')) as Record<string, unknown>
} catch {
  // Not there, or of no use to Claude Code either.
}
if (all && typeof all === 'object') {
  const left = Object.fromEntries(kept.filter((key) => all[key] !== undefined).map((key) => [key, all[key]]))
  // In one step, so that a sign-in is not lost if this is ended halfway.
  writeFileSync(`${folder}/${state}.new`, JSON.stringify(left), { mode: 0o600 })
  renameSync(`${folder}/${state}.new`, `${folder}/${state}`)
} else rmSync(`${folder}/${state}`, { force: true })
