import { serve } from '@hono/node-server'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { app } from './app.ts'
import { db, pool } from './db/client.ts'

// Apply any migrations that have not run yet, then start listening. With several
// API instances this should move to a separate deploy step.
const migrationsFolder = new URL('../drizzle', import.meta.url).pathname

// Postgres may still be starting when this container does, so keep trying for a while.
for (let attempt = 1; ; attempt++) {
  try {
    await migrate(db, { migrationsFolder })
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
