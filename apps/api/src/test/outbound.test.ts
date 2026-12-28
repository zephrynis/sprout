import assert from 'node:assert/strict'
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { OutboundError, type Resolver, classifyAddress, outboundRequest } from '../outbound.ts'

let server: Server
let origin: string
let port: number
/** What the server received, newest last. */
const seen: { method: string; url: string; host: string; body: string; authorization?: string }[] = []

before(async () => {
  server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    for await (const chunk of request) body += chunk
    seen.push({ method: request.method!, url: request.url!, host: request.headers.host!, body, authorization: request.headers.authorization })
    const url = new URL(request.url!, 'http://server')
    if (url.pathname === '/redirect') {
      response.writeHead(302, { Location: url.searchParams.get('to')! }).end()
    } else if (url.pathname === '/loop') {
      response.writeHead(302, { Location: '/loop' }).end()
    } else if (url.pathname === '/large') {
      response.end('x'.repeat(5000))
    } else if (url.pathname === '/long') {
      for (let i = 0; i < 100; i++) response.write(`line ${i} ${'x'.repeat(1000)}\n`)
      response.end('the end')
    } else if (url.pathname === '/slow') {
      setTimeout(() => response.end('late'), 2000).unref()
    } else if (url.pathname === '/drip') {
      // Headers at once, then a body that never finishes.
      response.writeHead(200)
      response.write('x')
    } else {
      response.writeHead(url.pathname === '/missing' ? 404 : 200).end('hello')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  origin = `http://127.0.0.1:${port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
})

const local = () => ({ origins: [origin], allowPrivateNetwork: true })
const refused = (pattern: RegExp) => (error: unknown) => error instanceof OutboundError && pattern.test(error.message)
const resolvesTo =
  (...addresses: string[]): Resolver =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))

describe('which addresses may be reached', () => {
  test('public addresses are allowed', () => {
    for (const address of ['140.82.121.4', '1.1.1.1', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1', '64:ff9b::1.1.1.1']) {
      assert.equal(classifyAddress(address), 'public', address)
    }
  })

  test('private and reserved addresses need permission, however they are written', () => {
    for (const address of [
      '10.0.0.1', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', '240.0.0.1',
      '::1', 'fc00::1', 'fd12:3456::1', '2001:db8::1', '2001::1',
      '::ffff:10.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::192.168.0.1', '2002:7f00:1::',
    ]) {
      assert.equal(classifyAddress(address), 'private', address)
    }
  })

  test('link-local, metadata and multicast addresses are always refused', () => {
    for (const address of [
      '169.254.169.254', '169.254.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '100.100.100.200',
      '::', 'fe80::1', 'fe80::1%eth0', 'ff02::1', 'fd00:ec2::254',
      '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '64:ff9b::169.254.169.254', '2002:a9fe:a9fe::', 'not an address',
    ]) {
      assert.equal(classifyAddress(address), 'forbidden', address)
    }
  })
})

describe('guarded requests', () => {
  test('the private network switch decides whether a local server is reached', async () => {
    const response = await outboundRequest(`${origin}/`, local())
    assert.equal(response.status, 200)
    assert.equal(response.body.toString(), 'hello')

    const https = { origins: ['https://127.0.0.1', 'https://[::1]', 'https://internal.example'], allowPrivateNetwork: false }
    const before = seen.length
    // The URL parser turns the odd spellings into 127.0.0.1.
    for (const address of ['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/']) {
      await assert.rejects(outboundRequest(address, https), refused(/private network/), address)
    }
    await assert.rejects(outboundRequest('https://internal.example/', https, {}, resolvesTo('10.0.0.5')), refused(/private network/))
    assert.equal(seen.length, before)
  })

  test('metadata addresses are refused even with the switch on', async () => {
    const target = { origins: ['http://169.254.169.254', 'http://metadata.example'], allowPrivateNetwork: true }
    await assert.rejects(outboundRequest('http://169.254.169.254/latest', target), refused(/not allowed/))
    await assert.rejects(
      outboundRequest('http://metadata.example/', target, {}, resolvesTo('::ffff:169.254.169.254')),
      refused(/not allowed/),
    )
  })

  test('one bad address among good ones is enough to refuse', async () => {
    const target = { origins: ['https://mixed.example'], allowPrivateNetwork: false }
    await assert.rejects(
      outboundRequest('https://mixed.example/', target, {}, resolvesTo('1.1.1.1', '127.0.0.1')),
      refused(/private network/),
    )
  })

  test('a name is resolved once, and the connection goes to the address that was checked', async () => {
    let lookups = 0
    const target = { origins: [`http://forge.invalid:${port}`], allowPrivateNetwork: true }
    const response = await outboundRequest(`http://forge.invalid:${port}/`, target, {}, async () => {
      lookups += 1
      return [{ address: lookups === 1 ? '127.0.0.1' : '169.254.169.254', family: 4 }]
    })
    // "forge.invalid" can never exist, so reaching the server proves DNS was not asked again.
    assert.equal(response.status, 200)
    assert.equal(lookups, 1)
    assert.equal(seen.at(-1)!.host, `forge.invalid:${port}`)
  })

  test('plain http, other origins and credentials in the address are refused', async () => {
    await assert.rejects(outboundRequest('http://example.com/', { origins: ['http://example.com'], allowPrivateNetwork: false }), refused(/https/))
    await assert.rejects(outboundRequest('http://127.0.0.1:1/', local()), refused(/different address/))
    await assert.rejects(outboundRequest(`http://user:pass@127.0.0.1:${port}/`, local()), refused(/user name/))
    await assert.rejects(outboundRequest('file:///etc/passwd', local()), refused(/https/))
  })

  test('redirects are followed for GET within the same origin, up to a limit', async () => {
    const response = await outboundRequest(`${origin}/redirect?to=/moved`, local())
    assert.equal(response.status, 200)
    assert.equal(seen.at(-1)!.url, '/moved')

    for (const to of ['http://169.254.169.254/', 'https://example.com/', `http://localhost:${port}/`]) {
      await assert.rejects(outboundRequest(`${origin}/redirect?to=${encodeURIComponent(to)}`, local()), refused(/different address/))
    }
    await assert.rejects(outboundRequest(`${origin}/loop`, local()), refused(/too many times/))

    const posted = await outboundRequest(`${origin}/redirect?to=/moved`, local(), { method: 'POST', body: 'secret' })
    assert.equal(posted.status, 302)
    assert.equal(seen.at(-1)!.body, 'secret')
  })

  test('a log kept elsewhere is followed there without the credentials, under the same rules', async () => {
    const to = (address: string) => `${origin}/redirect?to=${encodeURIComponent(address)}`
    const options = { followElsewhere: true, headers: { Authorization: 'Bearer secret' } }
    const response = await outboundRequest(to(`http://localhost:${port}/log`), local(), options)
    assert.equal(response.status, 200)
    assert.deepEqual(seen.slice(-2).map(({ url, authorization }) => [url.split('?')[0], authorization]), [['/redirect', 'Bearer secret'], ['/log', undefined]])

    await assert.rejects(outboundRequest(to('http://169.254.169.254/'), local(), options), refused(/not allowed/))
    const example = { origins: ['https://code.example'], allowPrivateNetwork: false }
    // Not to a private address either, unless that is allowed.
    await assert.rejects(outboundRequest('https://code.example/', example, options, resolvesTo('10.0.0.1')), refused(/private network/))
  })

  test('only the end of a long answer is kept if that is all that is wanted', async () => {
    const { body } = await outboundRequest(`${origin}/long`, local(), { keepEnd: 3000 })
    assert.ok(body.length >= 3000 && body.length < 100_000, String(body.length))
    assert.ok(body.toString().endsWith('the end'))
    await assert.rejects(outboundRequest(`${origin}/long`, local(), { keepEnd: 3000, maxBytes: 50_000 }), refused(/too much data/))
  })

  test('large, slow and unreachable answers end with a plain message', async () => {
    await assert.rejects(outboundRequest(`${origin}/large`, local(), { maxBytes: 1000 }), refused(/too much data/))
    await assert.rejects(outboundRequest(`${origin}/slow`, local(), { timeoutMs: 100 }), refused(/too long/))
    await assert.rejects(outboundRequest(`${origin}/drip`, local(), { timeoutMs: 100 }), refused(/too long/))
    await assert.rejects(
      outboundRequest('http://slow-dns.example/', { origins: ['http://slow-dns.example'], allowPrivateNetwork: true }, { timeoutMs: 50 }, () => new Promise(() => {})),
      refused(/too long/),
    )
    await assert.rejects(outboundRequest('http://127.0.0.1:9/', { origins: ['http://127.0.0.1:9'], allowPrivateNetwork: true }), refused(/Could not reach/))
    // An error status is still an answer.
    assert.equal((await outboundRequest(`${origin}/missing`, local())).status, 404)
  })
})
