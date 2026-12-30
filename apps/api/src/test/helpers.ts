/**
 * Test support: points the app at a separate `<name>_test` database, resets it,
 * and offers a small HTTP client that keeps cookies like a browser would.
 *
 * Import this before anything that touches the database; it must set
 * DATABASE_URL before `db/client.ts` reads it.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const baseUrl = process.env.DATABASE_URL
if (!baseUrl) throw new Error('DATABASE_URL is not set.')

const testUrl = new URL(baseUrl)
const testDatabase = `${testUrl.pathname.slice(1)}_test`
testUrl.pathname = `/${testDatabase}`

// Create the test database on first use. It is never the one the app itself uses.
const admin = new pg.Client({ connectionString: baseUrl })
await admin.connect()
const existing = await admin.query('select 1 from pg_database where datname = $1', [testDatabase])
if (existing.rowCount === 0) await admin.query(`create database "${testDatabase}"`)
await admin.end()

process.env.DATABASE_URL = testUrl.toString()
const attachmentsDir = await mkdtemp(join(tmpdir(), 'sprout-attachments-'))
process.env.SPROUT_ATTACHMENTS_DIR = attachmentsDir

const { migrate } = await import('drizzle-orm/node-postgres/migrator')
const { app } = await import('../app.ts')
const { db, pool } = await import('../db/client.ts')
const { stopStreams } = await import('../sync/hub.ts')
const { compareCopies, follow } = await import('./replay.ts')

await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) })
// Every other table hangs off one of these, so this empties the database.
await pool.query('truncate users, workspaces, instance_settings, oidc_providers, oauth_clients, integrations, agent_runs_at_runner cascade')

/** Call from `after()` so the test process can exit. */
export async function closeDatabase() {
  await stopStreams()
  await pool.end()
  await rm(attachmentsDir, { recursive: true, force: true })
}

export interface Response<T = any> {
  status: number
  body: T
  /** Where a redirect points, if the response is one. */
  location: string | null
  headers: Headers
}

/** A signed-out browser. Cookies set by responses are sent on later requests. */
export function createClient() {
  const cookies = new Map<string, string>()
  /** The workspace whose copies are compared after each request. */
  let workspaceId: string | null = null
  // Each test browser comes from its own address, so rate limits meant for one visitor
  // are not shared by every test in the file.
  const address = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`

  async function request<T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response<T>> {
    // Like the web app, which sends whom it shows along with every request about agents and models.
    if (/^\/(agents|ai)\//.test(path) && cookies.size > 0 && !headers['X-Sprout-Viewer']) {
      const { body: session } = await request('GET', '/auth/session')
      if (session?.user) headers = { ...headers, 'X-Sprout-Viewer': `${session.user.id}.${session.workspace.id}` }
    }
    const response = await app.request(`/api${path}`, {
      method,
      headers: {
        // Browsers send this on every POST; the CSRF check rejects body-less posts without it.
        Origin: 'http://localhost',
        'X-Forwarded-For': address,
        ...(cookies.size ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined || body instanceof File ? body : JSON.stringify(body),
    })
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(';')
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      // Servers delete a cookie by setting it empty with a date in the past.
      if (value === '' || attributes.some((attribute) => /max-age=0/i.test(attribute))) cookies.delete(name)
      else cookies.set(name, value)
    }
    const text = await response.text()
    const isJson = response.headers.get('content-type')?.includes('json')
    const session = isJson && response.ok && /^\/(auth\/(sign|session)|workspaces\/switch|invites\/accept|account$)/.test(path) ? JSON.parse(text) : null
    if (session?.user && session.workspace) {
      workspaceId = session.workspace.id as string
      await follow({ userId: session.user.id, workspaceId })
    }
    if (workspaceId) await compareCopies(workspaceId, `${method} ${path}`)
    return {
      status: response.status,
      body: text && isJson ? JSON.parse(text) : text || null,
      location: response.headers.get('location'),
      headers: response.headers,
    }
  }

  return {
    get: <T = any>(path: string) => request<T>('GET', path),
    post: <T = any>(path: string, body?: unknown) => request<T>('POST', path, body),
    patch: <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body),
    delete: <T = any>(path: string) => request<T>('DELETE', path),
    /** For tests that need full control, e.g. to send a request as another site would. */
    request,
    /** For requests whose answer does not end by itself. */
    cookie: () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
  }
}

export type Client = ReturnType<typeof createClient>

let counter = 0
/** A fresh email address, so tests never collide on the unique constraint. */
export const uniqueEmail = () => `user${++counter}-${Date.now()}@example.com`

export const PASSWORD = 'test-password'

/** Signs up a new account with its own workspace and returns a signed-in client. */
export async function signUpOwner(name = 'Owner', workspaceName = 'Acme') {
  const client = createClient()
  const email = uniqueEmail()
  const response = await client.post('/auth/sign-up', { name, email, password: PASSWORD, workspaceName })
  assert.equal(response.status, 201)
  return { client, email, session: response.body }
}

/** Has `owner` create an invite, then signs up a new account through it. */
export async function signUpInvited(owner: Client, name = 'Member') {
  const invite = await owner.post('/invites')
  assert.equal(invite.status, 201)
  const client = createClient()
  const email = uniqueEmail()
  const response = await client.post('/auth/sign-up', {
    name,
    email,
    password: PASSWORD,
    inviteToken: invite.body.token,
  })
  assert.equal(response.status, 201)
  return { client, email, session: response.body, token: invite.body.token as string }
}

/** Creates a team and returns it. */
export async function createTeam(client: Client, name = 'Engineering', key = 'ENG') {
  const response = await client.post('/teams', { name, key })
  assert.equal(response.status, 201)
  return response.body as { id: string; key: string; name: string }
}
