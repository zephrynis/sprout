import { defineConfig } from 'drizzle-kit'

// Only used by `pnpm db:generate`, which compares the schema to the existing
// migrations and never connects to a database.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
})
