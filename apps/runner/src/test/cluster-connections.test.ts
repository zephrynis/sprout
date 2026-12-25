/** Which calls to the cluster share a connection, against a stand-in for its API that speaks TLS. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { type Server, createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { Cluster } from '../kubernetes/cluster.ts'

const skip = spawnSync('openssl', ['version']).status === 0 ? false : 'openssl is not installed'

describe('connections to the cluster', { skip }, () => {
  let folder: string
  let server: Server
  let cluster: Cluster
  /** The number of the connection that each call came with. */
  let calls: { method: string; connection: number }[] = []
  let connections = 0
  /** Breaks a connection that is used again, as if it had been closed just then. */
  let breaksKept = false

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'sprout-cluster-'))
    const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')]
    const names = ['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1']
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', ...names, '-keyout', key, '-out', cert])
    assert.equal(made.status, 0, String(made.stderr))
    const ca = await readFile(cert, 'utf8')
    const numbers = new WeakMap<object, number>()
    server = createServer({ key: await readFile(key), cert: ca }, (request, response) => {
      const isKept = numbers.has(request.socket)
      if (!isKept) numbers.set(request.socket, ++connections)
      calls.push({ method: request.method!, connection: numbers.get(request.socket)! })
      if (isKept && breaksKept) return request.socket.destroy()
      response.end('{"items":[]}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`
    cluster = new Cluster({ url, ca, token: async () => 'token', namespace: 'agents' })
  })
  beforeEach(() => {
    calls = []
    connections = 0
    breaksKept = false
    cluster.close()
  })
  after(async () => {
    cluster?.close()
    server?.closeAllConnections()
    server?.close()
    await rm(folder, { recursive: true })
  })

  test('are shared by reads that follow each other, and never by changes', async () => {
    await cluster.list('pods', {})
    await cluster.find('pods', 'one')
    await cluster.create('pods', 'one', {}, {})
    await cluster.delete('pods', 'one')
    await cluster.list('pods', {})
    const of = (wanted: (method: string) => boolean) => calls.filter(({ method }) => wanted(method)).map(({ connection }) => connection)
    const reads = of((method) => method === 'GET')
    assert.equal(new Set(reads).size, 1)
    const changes = of((method) => method !== 'GET')
    assert.equal(new Set([...reads, ...changes]).size, 3)
  })

  test('that break as they are used again cost a read nothing but another try', async () => {
    await cluster.list('pods', {})
    breaksKept = true
    assert.deepEqual(await cluster.list('pods', {}), [])
    assert.deepEqual(calls.map(({ connection }) => connection), [1, 1, 2])
  })
})
