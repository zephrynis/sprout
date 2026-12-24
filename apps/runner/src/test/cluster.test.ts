import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readLines, readTime } from '../kubernetes/cluster.ts'

const time = '2026-12-23T10:00:00.123456789Z'

async function read(chunks: (string | Buffer)[], maxBytes?: number) {
  async function* source() {
    for (const chunk of chunks) yield Buffer.from(chunk)
  }
  const lines = []
  for await (const line of readLines(source(), readTime, maxBytes)) lines.push(line)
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
