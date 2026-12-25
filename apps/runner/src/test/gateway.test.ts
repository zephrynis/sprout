/**
 * What the gateway lets through and what it refuses, with the real program and a network that is made
 * up: see gateway/network.mjs. So this needs neither Docker nor a cluster. That nothing gets past the
 * gateway is tested in isolation.test.ts and kubernetes-isolation.test.ts.
 */
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { type IncomingHttpHeaders, type Server, createServer, request } from 'node:http'
import { type AddressInfo, type Socket, createServer as createTcpServer } from 'node:net'
import { createInterface } from 'node:readline'
import { after, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gatewayConfig, toolsAccess } from '../docker/docker.ts'
import { rangesOf } from '../gateway/addresses.ts'

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url))
const publicAddress = '93.184.215.14'
const nodeAddress = '20.30.40.50'
const operatorAddress = '20.30.41.7'

/** Every kind of place that is not the internet, with an address of each. */
const inside = {
  'this machine': '127.0.0.1',
  'another address of this machine': '127.8.9.10',
  'no address': '0.0.0.0',
  'a private network (10)': '10.0.0.1',
  'a private network (172)': '172.31.255.254',
  'a private network (192)': '192.168.1.1',
  'a service of the cluster': '10.96.0.1',
  'the gateway of another run': '10.244.3.7',
  'a shared network, and the metadata of Alibaba': '100.100.100.200',
  'a link-local address': '169.254.10.10',
  'the metadata of most clouds': '169.254.169.254',
  'the metadata of Oracle': '192.0.0.192',
  'the machine service of Azure': '168.63.129.16',
  multicast: '224.0.0.251',
  broadcast: '255.255.255.255',
  'the node': nodeAddress,
  'what the operator blocks': operatorAddress,
}

describe('the gateway', () => {
  let web: Server
  let echo: ReturnType<typeof createTcpServer>
  let gateways: ChildProcess[] = []
  let lines: Record<string, unknown>[] = []
  let port: number
  let received: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = []

  /** Starts one as the runner would. */
  async function start(openInternet: boolean) {
    const passwords = { tools: 'tools-password', agent: 'agent-password' }
    const hosts = { agent: ['agent.test:443', 'agent.test:80'], tools: ['mirror.test:80', 'mirror.test:443', 'moved.test:443', 'Beside.test:443'] }
    const settings = { privateHosts: ['mirror.test:80', 'mirror.test:443', 'agent.test:443', 'code.test:443'], blockedAddresses: ['20.30.41.0/24'] }
    const config = gatewayConfig(settings, [{ name: 'agent', hosts: hosts.agent }, toolsAccess({ hosts, openInternet })], passwords)
    const names = {
      'public.test': [publicAddress],
      'mirror.test': ['10.0.0.9'],
      'agent.test': ['10.0.0.8'],
      'code.test': ['10.0.0.7'],
      'moved.test': ['10.0.0.6'],
      'beside.test': [operatorAddress],
      // Public when it is looked up first, and private right after.
      'rebinding.test': [publicAddress, '169.254.169.254'],
      ...Object.fromEntries(Object.values(inside).map((address, i) => [`inside-${i}.test`, [address]])),
      // Other ways to write 127.0.0.1, which the system takes for that.
      '2130706433': ['127.0.0.1'],
      '0x7f.1': ['127.0.0.1'],
      '127.1': ['127.0.0.1'],
    }
    const webPort = (web.address() as AddressInfo).port
    const echoPort = (echo.address() as AddressInfo).port
    const routes = Object.fromEntries([publicAddress, '10.0.0.9', '10.0.0.8', operatorAddress].flatMap((address) => [[`${address}:80`, webPort], [`${address}:443`, echoPort], [`${address}:8443`, echoPort]]))
    const child = spawn(process.execPath, ['--import', new URL('gateway/network.mjs', import.meta.url).href, path('../gateway/gateway.ts')], {
      env: { ...process.env, GATEWAY: JSON.stringify(config), HOST_ADDRESS: nodeAddress, NAMES: JSON.stringify(names), ROUTES: JSON.stringify(routes) },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    gateways.push(child)
    return new Promise<number>((resolve, reject) => {
      child.on('exit', () => reject(new Error('The gateway ended.')))
      let own = 0
      createInterface({ input: child.stdout! }).on('line', (text) => {
        const line = JSON.parse(text) as Record<string, unknown>
        if (line.port) own = line.port as number
        else if (line.ready) resolve(own)
        else lines.push(line)
      })
    })
  }

  const authorization = (user: string) => `Basic ${Buffer.from(`${user}:${user}-password`).toString('base64')}`
  /** What came of asking for a tunnel, with what the other end says through it. */
  const tunnel = (target: string, user = 'tools') =>
    new Promise<{ status: number; said: string }>((resolve, reject) => {
      const call = request({ host: '127.0.0.1', port, method: 'CONNECT', path: target, headers: { 'Proxy-Authorization': authorization(user) } })
      call.on('connect', (response, socket) => {
        if (response.statusCode !== 200) return resolve({ status: response.statusCode ?? 0, said: '' })
        socket.on('data', (data) => {
          socket.destroy()
          resolve({ status: 200, said: String(data) })
        })
        socket.write('hello')
      })
      call.on('error', reject).end()
    })
  const plain = (url: string, { user = 'tools', method = 'GET', headers = {}, body }: { user?: string; method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((resolve, reject) => {
      const call = request({ host: '127.0.0.1', port, method, path: url, headers: { ...(user && { 'Proxy-Authorization': authorization(user) }), ...headers } })
      call.on('response', async (response) => {
        let text = ''
        try {
          for await (const chunk of response.setEncoding('utf8')) text += chunk
        } catch {
          text = 'cut off'
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text })
      })
      call.on('error', reject).end(body)
    })
  const dialled = () => lines.flatMap((line) => (line.dialled as string) ?? [])

  before(async () => {
    web = createServer(async (call, response) => {
      let body = ''
      for await (const chunk of call.setEncoding('utf8')) body += chunk
      received.push({ method: call.method, url: call.url, headers: call.headers, body })
      if (call.url === '/moved') return response.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }).end()
      if (call.url === '/broken') return void call.socket.end('nonsense\r\n\r\n')
      if (call.url === '/cut') return void response.writeHead(200, { 'Content-Length': '100' }).write('half', () => call.socket.destroy())
      response.writeHead(200, { 'X-Answer': 'yes', Connection: 'close, X-Hop', 'X-Hop': '1' }).end(`got ${body}`)
    })
    echo = createTcpServer((socket: Socket) => socket.on('error', () => {}).on('data', (data) => socket.write(`echo ${data}`)))
    for (const server of [web, echo]) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = await start(true)
  })
  beforeEach(() => {
    lines = []
    received = []
  })
  after(() => {
    for (const child of gateways) child.removeAllListeners('exit').kill()
    web?.close()
    echo?.close()
  })

  test('lets commands reach any public address, on any port', async () => {
    assert.deepEqual(await tunnel('public.test:443'), { status: 200, said: 'echo hello' })
    assert.deepEqual(await tunnel('PUBLIC.test:8443'), { status: 200, said: 'echo hello' })
    assert.deepEqual(await tunnel(`${publicAddress}:443`), { status: 200, said: 'echo hello' })
    assert.deepEqual(dialled(), [`${publicAddress}:443`, `${publicAddress}:8443`, `${publicAddress}:443`])
  })

  test('passes on plain requests with their content, and without what is only for the gateway', async () => {
    const headers = { 'X-Own': 'kept', Host: 'elsewhere.test', Connection: 'X-Secret', 'X-Secret': 'dropped', 'Content-Length': '4' }
    const answer = await plain('http://public.test/a/b?c=d', { method: 'POST', body: 'data', headers })
    assert.deepEqual([answer.status, answer.text, answer.headers['x-answer'], answer.headers['x-hop']], [200, 'got data', 'yes', undefined])
    const chunked = await plain('http://public.test/chunked', { method: 'PUT', body: 'pieces', headers: { 'Transfer-Encoding': 'chunked' } })
    assert.equal(chunked.text, 'got pieces')
    assert.deepEqual(received.map(({ method, url, body }) => [method, url, body]), [['POST', '/a/b?c=d', 'data'], ['PUT', '/chunked', 'pieces']])
    const [first] = received
    assert.equal(first.headers.host, 'public.test')
    assert.equal(first.headers['x-own'], 'kept')
    assert.equal(first.headers['x-secret'], undefined)
    assert.doesNotMatch(JSON.stringify(received), /proxy|tools-password/i)
    assert.deepEqual(lines.filter(({ connect }) => connect), [
      { connect: 'public.test:80', by: 'tools', result: 'allowed' },
      { connect: 'public.test:80', by: 'tools', result: 'allowed' },
    ])
  })

  for (const [i, [what, address]] of Object.entries(inside).entries()) {
    test(`refuses ${what}, by address and by name`, async () => {
      for (const host of [address, `inside-${i}.test`]) {
        for (const at of [80, 443]) assert.equal((await tunnel(`${host}:${at}`)).status, 403, `${host}:${at}`)
        assert.equal((await plain(`http://${host}/`)).status, 403, host)
        assert.equal((await plain(`http://${host}:8080/`)).status, 403, host)
      }
      assert.deepEqual(dialled(), [])
    })
  }

  test('refuses other ways to write such an address, IPv6, and what is no address', async () => {
    for (const host of ['2130706433', '0x7f.1', '127.1', '[::1]', '[::ffff:127.0.0.1]', '[fd00:ec2::254]']) {
      assert.equal((await tunnel(`${host}:80`)).status, 403, host)
      assert.equal((await plain(`http://${host}/`)).status, 403, host)
    }
    for (const target of ['public.test', 'public.test:', 'user@public.test:443', 'public.test:443.example.com:443', 'public.test:443/x', '-x:443']) {
      assert.equal((await tunnel(target)).status, 403, target)
    }
    assert.equal((await plain('ftp://public.test/')).status, 403)
    assert.equal((await plain('https://public.test/')).status, 403)
    assert.deepEqual(dialled(), [])
  })

  test('connects to the address it checked, whatever the name leads to after that', async () => {
    assert.equal((await tunnel('rebinding.test:443')).status, 200)
    assert.deepEqual(dialled(), [`${publicAddress}:443`])
    assert.equal((await tunnel('rebinding.test:443')).status, 403)
    assert.equal((await plain('http://rebinding.test/')).status, 403)
    assert.deepEqual(dialled(), [`${publicAddress}:443`])
  })

  test('does not follow a redirect, and refuses where it leads', async () => {
    const { status, headers } = await plain('http://public.test/moved')
    assert.deepEqual([status, headers.location], [302, 'http://169.254.169.254/latest/meta-data/'])
    assert.equal((await plain(headers.location!)).status, 403)
    assert.deepEqual(dialled(), [`${publicAddress}:80`])
  })

  test('lets a private address through only for who has the host on its own list', async () => {
    assert.equal((await tunnel('mirror.test:443')).status, 200)
    assert.equal((await plain('http://mirror.test/')).status, 200)
    // These may be private, but not for commands.
    for (const target of ['agent.test:443', 'code.test:443']) assert.equal((await tunnel(target)).status, 403, target)
    // On the list, and not said to be private.
    assert.equal((await tunnel('moved.test:443')).status, 403)
    // Another port of a host that may be.
    assert.equal((await tunnel('mirror.test:8443')).status, 403)
    // What the operator lists counts for more than what they block.
    assert.equal((await tunnel('beside.test:443')).status, 200)
  })

  test('keeps the agent to its list, without plain requests', async () => {
    assert.equal((await tunnel('agent.test:443', 'agent')).status, 200)
    lines = []
    for (const target of ['public.test:443', `${publicAddress}:443`, 'mirror.test:443', 'code.test:443']) {
      assert.equal((await tunnel(target, 'agent')).status, 403, target)
    }
    for (const url of ['http://public.test/', 'http://agent.test/', 'http://agent.test:443/']) assert.equal((await plain(url, { user: 'agent' })).status, 403, url)
    assert.deepEqual(dialled(), [])
  })

  test('asks for a password before anything else', async () => {
    for (const user of ['nobody', '']) {
      const { status, headers } = await plain('http://public.test/', { user })
      assert.deepEqual([status, headers['proxy-authenticate']], [407, 'Basic'])
    }
    assert.equal((await tunnel('public.test:443', 'nobody')).status, 407)
    assert.deepEqual(dialled(), [])
  })

  test('survives hosts that are not there or answer nonsense', async () => {
    assert.equal((await tunnel('not-there.test:443')).status, 502)
    assert.equal((await plain('http://not-there.test/')).status, 502)
    assert.equal((await tunnel(`${publicAddress}:99999`)).status, 502)
    assert.equal((await plain(`http://${publicAddress}:9/`)).status, 502)
    assert.equal((await plain('http://public.test/broken')).status, 502)
    assert.equal((await plain('http://public.test/cut')).text, 'cut off')
    assert.equal((await plain('http://public.test/')).status, 200)
  })

  test('holds commands to their list too, if the operator says so', async () => {
    port = await start(false)
    lines = []
    for (const target of ['public.test:443', `${publicAddress}:443`, 'agent.test:443']) assert.equal((await tunnel(target)).status, 403, target)
    assert.equal((await plain('http://public.test/')).status, 403)
    assert.deepEqual(dialled(), [])
    assert.equal((await tunnel('mirror.test:443')).status, 200)
    assert.equal((await plain('http://mirror.test/')).status, 200)
  })
})

test('ranges that make no sense are refused, rather than left out', () => {
  assert.equal(rangesOf(['1.2.3.0/24'])('1.2.3.4'), true)
  assert.equal(rangesOf(['1.2.3.4'])('1.2.3.5'), false)
  for (const range of ['example.com', '1.2.3.0/33', '1.2.3.0/', '1.2.3.0/24/1', '::1', '']) assert.throws(() => rangesOf([range]), /is not an IPv4 address/)
})
