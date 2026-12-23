/** Test support: a workspace that shows one repository from a stand-in host, with people to act in it. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { type CodeHostStandIn, type Kind, startCodeHost } from './code-host.ts'
import { type Client, signUpInvited, signUpOwner } from './helpers.ts'

const { db } = await import('../db/client.ts')
const { pullRequests, repositories } = await import('../db/schema.ts')
const { runJobs, forgetPauses } = await import('../pulls/worker.ts')

export const ada = { id: 11, login: 'ada' }
export const ben = { id: 12, login: 'ben' }
export const cat = { id: 13, login: 'cat' }
/** Whose token the workspace reads with. */
export const reader = { id: 40, login: 'reader' }

const READ_SCOPES = { github: [], gitlab: ['read_api'], forgejo: ['read:user', 'read:repository', 'read:issue'] }
const ACT_SCOPES = { github: [], gitlab: ['api'], forgejo: ['read:user', 'write:repository', 'write:issue'] }

export interface Setup {
  kind: Kind
  host: CodeHostStandIn
  integrationId: string
  /** Owns the workspace and administers the installation, if this was the first account. */
  owner: Client
  ownerId: string
  connectionId: string
  repositoryId: string
}

export async function setUp(kind: Kind, admin: Client, { show = true } = {}): Promise<Setup> {
  process.env.SPROUT_SECRET_KEY ??= randomBytes(32).toString('base64')
  const host = await startCodeHost(kind)
  host.state.repos.push(
    { id: 1, name: 'acme/website', private: true, readers: ['ada', 'ben', 'cat', 'reader'], writers: ['ada', 'ben'] },
    { id: 2, name: 'acme/api', private: true, readers: ['ada', 'reader'] },
  )
  const added = await admin.post('/admin/integrations', { provider: kind, name: `${kind} stand-in`, baseUrl: host.baseUrl, allowPrivateNetwork: true })
  assert.equal(added.status, 201, JSON.stringify(added.body))
  const { client: owner, session } = await signUpOwner('Olga Owner')
  const connected = await owner.post('/connections', {
    integrationId: added.body.id, owner: 'workspace', token: host.createToken(reader, READ_SCOPES[kind]),
  })
  assert.equal(connected.status, 201, JSON.stringify(connected.body))
  const setup = { kind, host, integrationId: added.body.id, owner, ownerId: session.user.id, connectionId: connected.body.id, repositoryId: '' }
  if (show) await showRepository(setup)
  return setup
}

export async function showRepository(setup: Setup) {
  const shown = await setup.owner.request('PUT', `/connections/${setup.connectionId}/repositories`, { repositoryIds: ['1'] })
  assert.equal(shown.status, 200, JSON.stringify(shown.body))
  setup.repositoryId = shown.body[0].id
}

/** Connects someone's own account at the host, able to act unless told otherwise. */
export async function connectAccount(setup: Setup, client: Client, person: { id: number; login: string }, options: { scopes?: string[]; readOnly?: boolean } = {}) {
  const token = setup.host.createToken(person, options.scopes ?? ACT_SCOPES[setup.kind])
  if (options.readOnly) setup.host.state.tokens.get(token)!.readOnly = true
  const connected = await client.post('/connections', { integrationId: setup.integrationId, owner: 'personal', token })
  assert.equal(connected.status, 201, JSON.stringify(connected.body))
  return connected.body.id as string
}

export async function addMember(setup: Setup, name: string) {
  const { client, session } = await signUpInvited(setup.owner, name)
  return { client, id: session.user.id as string }
}

/** Reads the repository's list and everything that follows from it, as the worker would. */
export async function sync(setup: Setup) {
  forgetPauses()
  await db.update(repositories).set({ nextSyncAt: new Date(0) }).where(eq(repositories.id, setup.repositoryId))
  const { enqueueDue } = await import('../pulls/worker.ts')
  await enqueueDue()
  await runJobs({ due: () => new Date(Date.now() + 10_000) })
}

export async function pullRow(setup: Setup, number: number) {
  const [row] = await db.select().from(pullRequests).where(and(eq(pullRequests.repositoryId, setup.repositoryId), eq(pullRequests.number, number)))
  return row
}
