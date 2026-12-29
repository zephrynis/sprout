import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { startAgentWorker } from './agents/worker.ts'
import { app } from './app.ts'
import { encryptStoredClientSecrets } from './client-secrets.ts'
import { reencryptConnectionSecrets } from './connections/credentials.ts'
import { startDailyChecks } from './connections/daily-check.ts'
import { pool } from './db/client.ts'
import { runMigrations } from './db/migrate.ts'
import { startReleaseChecks } from './releases.ts'
import { startWorker } from './pulls/worker.ts'
import { secretKeys } from './secrets.ts'
import { stopStreams } from './sync/hub.ts'
import { startPruning } from './sync/prune.ts'

// Stops here if an encryption key is set but malformed, rather than quietly not encrypting.
const keys = secretKeys()

// Apply any migrations that have not run yet, then start listening.
// Postgres may still be starting when this container does, so keep trying for a while.
for (let attempt = 1; ; attempt++) {
  try {
    await runMigrations()
    break
  } catch (error) {
    if (attempt >= 30) throw error
    console.log(`Database not ready (attempt ${attempt}); retrying in 1s.`)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

if (keys) {
  const changed = (await encryptStoredClientSecrets()) + (await reencryptConnectionSecrets())
  if (changed > 0) console.log(`Encrypted ${changed} stored secret(s) with the current key.`)
  if (keys.previous) {
    console.log(
      'All stored secrets use SPROUT_SECRET_KEY. Once every API instance has restarted with it, SPROUT_SECRET_KEY_PREVIOUS can be removed.',
    )
  }
} else {
  console.log(
    'SPROUT_SECRET_KEY is not set, so integrations are off and single sign-on client secrets are stored unencrypted. See docs/deployment.md.',
  )
}
startDailyChecks()
startReleaseChecks()
startWorker()
startAgentWorker()
startPruning()

const port = Number(process.env.PORT ?? 3000)
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Sprout API listening on http://localhost:${info.port}`)
}) as Server

// Finish in-flight requests before exiting when the container is stopped.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // They would stay open for as long as someone has Sprout open.
    void stopStreams()
    server.close(() => {
      void pool.end().then(() => process.exit(0))
    })
    // Browsers go on using the connections they have, which would never end.
    setInterval(() => server.closeIdleConnections(), 200)
  })
}
