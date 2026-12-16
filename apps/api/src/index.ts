import { serve } from '@hono/node-server'
import { app } from './app.ts'
import { pool } from './db/client.ts'
import { runMigrations } from './db/migrate.ts'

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

const port = Number(process.env.PORT ?? 3000)
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Sprout API listening on http://localhost:${info.port}`)
})

// Finish in-flight requests before exiting when the container is stopped.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      void pool.end().then(() => process.exit(0))
    })
  })
}
