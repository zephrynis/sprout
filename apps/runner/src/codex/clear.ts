/**
 * Deletes what Codex left beside the sign-in: it keeps settings, logs and databases there, which can
 * quote private code and would reach the next run. Runs before and after each run.
 */
import { readdirSync, rmSync } from 'node:fs'

const folder = '/codex'
/** The sign-in, and what a volume with a file system of its own has, which nobody else may delete. */
const kept = ['auth.json', 'lost+found']

for (const name of readdirSync(folder)) if (!kept.includes(name)) rmSync(`${folder}/${name}`, { recursive: true, force: true })
