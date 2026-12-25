/** What can be tested about the Docker backend without Docker. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { type DockerConfig, DockerRunner, defaultDockerLimits } from '../docker/docker.ts'
import { type LogLine, printsTooMuch, readEntries, readLines } from '../docker/engine.ts'
import { defaultLimits } from '../runner.ts'

/** One entry as Docker sends it. */
function frame(text: string, stream: LogLine['stream'] = 'stdout') {
  const entry = Buffer.from(`2026-12-23T12:00:00.123456789Z ${text}`)
  const header = Buffer.alloc(8)
  header[0] = stream === 'stderr' ? 2 : 1
  header.writeUInt32BE(entry.length, 4)
  return Buffer.concat([header, entry])
}

/** Goes on for as long as it is read, up to a point where a reader without limits has clearly failed. */
function endless(text: string, stream?: LogLine['stream']) {
  const sent = { frames: 0, closed: false }
  async function* source() {
    try {
      while (sent.frames < 10_000) {
        sent.frames++
        yield frame(text, stream)
      }
    } finally {
      sent.closed = true
    }
  }
  return { sent, source: source() }
}

async function* chunks(...all: Buffer[]) {
  yield* all
}

async function linesOf(source: AsyncIterable<Buffer>, maxBytes?: number) {
  const lines: LogLine[] = []
  for await (const line of readLines(readEntries(source), maxBytes)) lines.push(line)
  return lines.map(({ stream, text }) => [stream, text])
}

describe('reading logs', () => {
  test('joins what Docker cut, however the bytes arrive', async () => {
    const all = Buffer.concat([frame('one '), frame('error\n', 'stderr'), frame('é\n'), frame('\n'), frame('no end')])
    const expected = [
      ['stderr', 'error'],
      ['stdout', 'one é'],
      ['stdout', ''],
      ['stdout', 'no end'],
    ]
    assert.deepEqual(await linesOf(chunks(all)), expected)
    assert.deepEqual(await linesOf(chunks(...[...all].map((byte) => Buffer.from([byte])))), expected)
  })

  test('keeps nothing of a line that is too long, and goes on after it', async () => {
    const part = 'x'.repeat(60)
    const source = chunks(frame(part), frame(part), frame('end\n'), frame('fine\n'), frame(part), frame(part))
    assert.deepEqual(await linesOf(source, 100), [
      ['stdout', null],
      ['stdout', 'fine'],
      ['stdout', null],
    ])
  })

  test('refuses a frame that no log has, instead of waiting for all of it', async () => {
    const header = Buffer.from([1, 0, 0, 0, 0xff, 0xff, 0xff, 0xff])
    await assert.rejects(linesOf(chunks(header)), /cannot be read/)
  })
})

describe('the limit on output', () => {
  const part = 'x'.repeat(16_384)

  for (const stream of ['stdout', 'stderr'] as const) {
    test(`stops at the entry that is too much, without an end of the line, on ${stream}`, async () => {
      const { sent, source } = endless(part, stream)
      let heard = 0
      assert.equal(await printsTooMuch(readEntries(source), { bytes: 100_000, lineBytes: 1e9 }, () => heard++), true)
      assert.equal(sent.frames, 7)
      assert.equal(heard, 7)
      assert.ok(sent.closed)
    })
  }

  test('stops at a single line that is too long', async () => {
    const { sent, source } = endless(part)
    assert.equal(await printsTooMuch(readEntries(source), { bytes: 1e9, lineBytes: 50_000 }), true)
    assert.equal(sent.frames, 4)
  })

  test('counts bytes and not characters, and what Docker adds to empty lines', async () => {
    const wide = endless(`${'é'.repeat(1000)}\n`)
    assert.equal(await printsTooMuch(readEntries(wide.source), { bytes: 10_000, lineBytes: 1e9 }), true)
    assert.equal(wide.sent.frames, 5)
    const empty = endless('\n')
    assert.equal(await printsTooMuch(readEntries(empty.source), { bytes: 10_000, lineBytes: 1e9 }), true)
    assert.ok(empty.sent.frames < 300)
  })

  test('lets through many lines that are each short enough', async () => {
    const source = chunks(...Array.from({ length: 50 }, () => frame(`${'x'.repeat(90)}\n`)))
    assert.equal(await printsTooMuch(readEntries(source), { bytes: 1e6, lineBytes: 100 }), false)
  })
})

test('nothing starts on a Docker Engine before 28, or one that does not say what it is', async () => {
  let version = '28.0.0'
  const changes: string[] = []
  const server = createServer((request, response) => {
    if (request.method !== 'GET') changes.push(`${request.method} ${request.url}`)
    // As an old engine does it: only paths without a version still work.
    if (request.url === '/version') return response.end(JSON.stringify({ Version: version }))
    if (version !== '28.0.0') return response.writeHead(400).end('{"message":"client version 1.48 is too new"}')
    response.end('[]')
  })
  const id = `sprout-test-${randomUUID().slice(0, 8)}`
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${id}` : join(tmpdir(), `${id}.sock`)
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  try {
    const program = { image: 'none', command: [] }
    const config: DockerConfig = {
      name: id,
      socketPath,
      gatewayImage: 'none',
      programs: { signIn: { subscription: program, console: program }, account: program, signOut: program, clear: program, changes: program, fetch: program, check: program, push: program, agent: program, tools: program },
      agentReader: () => () => [],
      hosts: { agent: [], tools: [] },
      privateHosts: [],
      openInternet: true,
      blockedAddresses: [],
      limits: defaultLimits,
      ...defaultDockerLimits,
    }
    const runner = await DockerRunner.open(config)
    for (version of ['27.5.1', '9.0.0', 'dev']) {
      const problem = `Docker Engine 28 or newer is needed. This is ${version}.`
      assert.deepEqual(await runner.check(), { ready: false, problems: [problem] })
      await assert.rejects(runner.startSignIn(randomUUID(), 'subscription'), { code: 'not_ready', message: problem })
      await assert.rejects(DockerRunner.open(config), { code: 'not_ready', message: problem })
    }
    assert.deepEqual(changes, [])
    await runner.close()
  } finally {
    server.close()
  }
})
