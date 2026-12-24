/** Sending commits to the drop box as repository code could, and on from there to the code host. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request as send } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { DropBox } from '../gateway/drop-box.ts'
import { agentAskSchema } from '../input.ts'
import { GitWorld, prefix } from './git-world.ts'

const folder = mkdtempSync(join(tmpdir(), 'sprout-drop-'))
let box: DropBox
let server: Server
let url = ''

before(async () => {
  server = createServer((request: IncomingMessage, response: ServerResponse) => void box.receive(request, response))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(() => {
  for (const name of readdirSync(folder)) rmSync(join(folder, name))
  box = new DropBox({ folder, maxBytes: 1000, maxTotalBytes: 2500 })
})
after(() => {
  server.close()
  rmSync(folder, { recursive: true, force: true })
})

async function drop(body: string | Buffer) {
  const response = await fetch(url, { method: 'POST', body: new Uint8Array(Buffer.from(body)) })
  return { status: response.status, id: response.status === 201 ? ((await response.json()) as { id: string }).id : '' }
}
/** In pieces, so that its size is not announced. Resolves once the connection is over. */
const dropSlowly = (pieces: number, whole = true) =>
  new Promise<number | null>((resolve) => {
    const call = send(url, { method: 'POST' })
    call.on('response', (response) => resolve(response.statusCode ?? null)).on('error', () => resolve(null))
    for (let i = 0; i < pieces; i++) call.write('x'.repeat(100))
    if (whole) call.end()
    else setTimeout(() => call.destroy(), 100)
  })
const files = () => readdirSync(folder)

test('keeps a file for the one request that names it', async () => {
  const { id } = await drop('commits')
  const request = randomUUID()
  assert.deepEqual(box.claim({ kind: 'publish', bundle: id, repository: 'a/b' }, request), { kind: 'publish', repository: 'a/b' })
  assert.deepEqual(files(), [`${request}.bundle`])
  assert.equal(readFileSync(join(folder, `${request}.bundle`), 'utf8'), 'commits')
  assert.equal(box.claim({ kind: 'publish', bundle: id }, randomUUID()), null)
  box.release(request)
  assert.deepEqual(files(), [])
})

test('knows only files that it was sent', () => {
  for (const bundle of [undefined, null, 7, '', '../../etc/passwd', randomUUID(), { toString: () => 'x' }]) {
    assert.equal(box.claim({ kind: 'publish', bundle }, randomUUID()), null)
  }
  // Whether these make sense is for others to say.
  for (const ask of [null, 'text', [], { kind: 'open', repository: 'a/b' }]) assert.deepEqual(box.claim(ask, randomUUID()), ask)
})

test('refuses what is too large, whether it says so or not', async () => {
  assert.equal((await drop('x'.repeat(1001))).status, 413)
  await dropSlowly(50)
  assert.deepEqual(files(), [])
  assert.equal((await drop('x'.repeat(1000))).status, 201)
})

test('keeps nothing that did not arrive whole', async () => {
  await dropSlowly(3, false)
  while (files().length > 0) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal((await drop('whole')).status, 201)
})

test('gives up on a file that takes too long, and takes the next one', async () => {
  box = new DropBox({ folder, maxMs: 100 })
  const call = send(url, { method: 'POST' })
  const ended = new Promise<void>((resolve) => call.on('error', () => resolve()))
  call.write('x')
  await ended
  assert.deepEqual(files(), [])
  assert.equal((await drop('whole')).status, 201)
})

test('counts what is there after a restart, and removes what nobody can name any more', async () => {
  const request = randomUUID()
  writeFileSync(join(folder, `${randomUUID()}.upload`), 'x'.repeat(1000))
  writeFileSync(join(folder, `${request}.bundle`), 'x'.repeat(900))
  box = new DropBox({ folder, maxBytes: 1000, maxTotalBytes: 1000 })
  assert.deepEqual(files(), [`${request}.bundle`])
  assert.equal(await drop('x'.repeat(200)).then(({ status }) => status, () => null), null)
  box.release(request)
  assert.deepEqual(files(), [])
  assert.equal((await drop('x'.repeat(200))).status, 201)
})

test('has a limit for everything together, and makes room only by dropping what nobody asked about', async () => {
  const claimed = [randomUUID(), randomUUID()]
  for (const request of claimed) box.claim({ kind: 'publish', bundle: (await drop('x'.repeat(1000))).id }, request)
  assert.equal(await drop('x'.repeat(900)).then(({ status }) => status, () => null), null)
  assert.deepEqual(files().sort(), claimed.map((request) => `${request}.bundle`).sort())
  const small = [await drop('1'), await drop('2'), await drop('3'), await drop('4')]
  assert.equal(files().length, 5)
  assert.equal(box.claim({ kind: 'publish', bundle: small[0].id }, randomUUID()), null)
  assert.notEqual(box.claim({ kind: 'publish', bundle: small[3].id }, randomUUID()), null)
})

test('takes commits from the agent to the code host', async () => {
  const world = await GitWorld.open()
  try {
    box = new DropBox({ folder })
    const name = `${prefix}/1-schema`
    const commit = world.commit({ a: '1' })
    const { id } = await drop(readFileSync(world.bundle(commit)))
    const request = randomUUID()
    const branch = { name, commit, title: 'A title', description: '' }
    // What is left after claiming is what the runner accepts today.
    const ask = agentAskSchema.parse(box.claim({ kind: 'publish', repository: 'acme/website', branches: [branch], bundle: id }, request))
    assert.equal(ask.kind, 'publish')
    const allowed = world.allowed([{ name, commit }])
    const checked = world.check(allowed, join(folder, `${request}.bundle`))
    assert.equal(world.push(allowed, checked.pack).result, 'pushed')
    assert.equal(world.refs()[`refs/heads/${name}`], commit)
    box.release(request)
    assert.ok(!existsSync(join(folder, `${request}.bundle`)))
  } finally {
    world.close()
  }
})