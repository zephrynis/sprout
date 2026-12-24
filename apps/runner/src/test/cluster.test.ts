import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { describe, test } from 'node:test'
import { type LogSource, printsTooMuch, readLines, readLogs, readTime, untilClosed } from '../kubernetes/cluster.ts'

const time = '2026-12-23T10:00:00.123456789Z'

async function read(chunks: (string | Buffer)[], maxBytes?: number) {
  async function* source() {
    for (const chunk of chunks) yield Buffer.from(chunk)
  }
  const lines = []
  for await (const line of readLines(source(), readTime, { maxBytes })) lines.push(line)
  return lines
}

describe('what Kubernetes keeps of the output', () => {
  test('is read line by line, however it arrives', async () => {
    const all = Buffer.from(`${time} één\n${time} \n${time} last`)
    const expected = ['één', '', 'last']
    assert.deepEqual((await read([all])).map(({ text }) => text), expected)
    const bytes = [...all].map((byte) => Buffer.of(byte))
    assert.deepEqual((await read(bytes)).map(({ text }) => text), expected)
  })

  test('has times that sort as text, whatever their precision and zone', () => {
    const at = Date.parse('2026-12-23T10:00:00.123Z')
    assert.equal(readTime(`${time} x`)?.at, at)
    assert.equal(readTime('2026-12-23T12:00:00.123456789+02:00 x')?.key, readTime(`${time} x`)?.key)
    const keys = ['00Z', '00.05Z', '00.1Z', '00.100000001Z', '01Z'].map((end) => readTime(`2026-12-23T10:00:${end} x`)!.key)
    assert.deepEqual([...keys].sort(), keys)
    assert.equal(new Set(keys).size, keys.length)
  })

  test('leaves out what the cluster itself says there', async () => {
    assert.deepEqual(await read(['unable to retrieve container logs for containerd://x\n']), [])
  })

  test('keeps the time but not the text of a line that is too long', async () => {
    const lines = await read([`${time} `, 'x'.repeat(300), 'x'.repeat(300), `\n${time} short\n`], 200)
    assert.deepEqual(lines.map(({ text }) => text), [null, 'short'])
    assert.equal(lines[0].at, lines[1].at)
  })
})

/** A pod whose output is read over several connections. It has ended before the last of them. */
function output(...connections: string[]) {
  const since: (number | undefined)[] = []
  const source: LogSource = {
    isEnded: async () => since.length === connections.length - 1,
    async *output(_follow, from) {
      since.push(from)
      // In pieces, because a time can be cut in two as well.
      for (const piece of connections[since.length - 1].match(/[^]{1,7}/g) ?? []) yield Buffer.from(piece)
    },
  }
  return { source, since }
}

describe('following output over a connection that breaks', () => {
  const later = '2026-12-23T10:00:00.2Z'

  test('leaves out what was there before, and nothing else that has the same time', async () => {
    const { source, since } = output(`${time} a\n${time} b\n`, `${time} a\n${time} b\n${time} b\n${time} c\n${later} d\n`, `${later} d\n${later} d\n`)
    const lines = []
    for await (const { text } of readLogs(source, { follow: true })) lines.push(text)
    assert.deepEqual(lines, ['a', 'b', 'b', 'c', 'd', 'd'])
    assert.deepEqual(since, [undefined, readTime(`${time} x`)!.at, readTime(`${later} x`)!.at])
  })

  test('does not wait for lines that the cluster no longer has', async () => {
    const { source } = output(`${time} a\n${time} b\n`, `${later} c\n${later} d\n${later} e\n`)
    const lines = []
    for await (const { text } of readLogs(source, { follow: true })) lines.push(text)
    assert.deepEqual(lines, ['a', 'b', 'c', 'd', 'e'])
  })

  test('gives a line that was cut in two only once it is whole, or the pod has ended', async () => {
    const { source } = output(`${time} a\n${later} hal`, `${time} a\n${later} half\n${later} no end`)
    const lines = []
    for await (const { text } of readLogs(source, { follow: true })) lines.push(text)
    assert.deepEqual(lines, ['a', 'half', 'no end'])
  })

  test('counts everything once, and not the times that the cluster adds', async () => {
    const { signal } = new AbortController()
    // Three lines of 10 bytes with their ends, read over and over.
    const line = `${time} 123456789\n`
    const connections = [line, line + line, line.repeat(3), line.repeat(3), line.repeat(3)]
    let heard = 0
    assert.equal(await printsTooMuch(output(...connections).source, { bytes: 30, lineBytes: 9 }, signal, () => heard++), false)
    assert.ok(heard >= 3)
    assert.equal(await printsTooMuch(output(...connections).source, { bytes: 29, lineBytes: 9 }, signal), true)
    assert.equal(await printsTooMuch(output(...connections).source, { bytes: 30, lineBytes: 8 }, signal), true)
    assert.equal(await printsTooMuch(output(`${time} \n`.repeat(31)).source, { bytes: 30, lineBytes: 9 }, signal), true)
  })

  test('counts a line without an end once, and does not take reading it again for output', async () => {
    const { signal } = new AbortController()
    const open = `${time} ${'x'.repeat(20)}`
    let heard: number[] = []
    const { source, since } = output(open, open, open, `${open}y`)
    assert.equal(await printsTooMuch(source, { bytes: 21, lineBytes: 21 }, signal, () => heard.push(since.length)), false)
    assert.deepEqual([...new Set(heard)], [1, 4])
    assert.equal(await printsTooMuch(output(open, `${open}yz`).source, { bytes: 21, lineBytes: 100 }, signal), true)
  })
})

describe('writing to a pod', () => {
  const nothing = Buffer.alloc(0)
  const message = (kind: number, data: Buffer) => Buffer.concat([Buffer.of(0x80 | kind, data.length), data])
  const close = (code: number) => message(8, Buffer.of(code >> 8, code & 0xff))
  const connection = () => new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() })

  test('has worked once the cluster says that the connection ended well', async () => {
    await untilClosed(connection(), Buffer.concat([message(1, Buffer.of(0)), close(1000)]))
    const socket = connection()
    const closed = untilClosed(socket, nothing)
    // The end can come in pieces, and with a break right after it.
    for (const byte of close(1000)) socket.push(Buffer.of(byte))
    socket.push(null)
    await closed
    await untilClosed(connection(), Buffer.concat([message(2, Buffer.from('\u0003{"status":"Success"}')), close(1000)]))
  })

  test('has failed if the connection breaks, ends without a word or ends with an error', async () => {
    const broken = connection()
    const breaks = assert.rejects(untilClosed(broken, nothing), /broke before it took what was written: ECONNRESET/)
    broken.destroy(new Error('ECONNRESET'))
    await breaks
    const silent = connection()
    const ends = assert.rejects(untilClosed(silent, message(1, Buffer.of(0))), /broke before it took/)
    silent.push(null)
    await ends
    await assert.rejects(untilClosed(connection(), close(1011)), /1011/)
    await assert.rejects(untilClosed(connection(), message(8, nothing)), /code null/)
    const said = message(2, Buffer.from('\u0003{"status":"Failure","message":"no such pod"}'))
    await assert.rejects(untilClosed(connection(), Buffer.concat([said, close(1000)])), /no such pod/)
    await assert.rejects(untilClosed(connection(), nothing, 20), /did not take/)
  })
})
