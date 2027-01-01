/** Uses a folder, or the bucket that SPROUT_S3_URL and the settings beside it name. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

const { MAX_ATTACHMENT_BYTES, storage } = await import('../attachments.ts')
const { pool } = await import('../db/client.ts')

after(closeDatabase)

const BINARY = { 'Content-Type': 'application/octet-stream' }

async function setUp() {
  const { client } = await signUpOwner()
  const team = await createTeam(client)
  await client.post('/issues', { teamId: team.id, title: 'Broken' })
  return client
}

const start = (client: Client, { name, size }: { name: string; size: number }) => client.post('/issues/ENG-1/attachments', { name, size })

async function send(client: Client, uploadUrl: string, file: File) {
  if (!uploadUrl.startsWith('/api/')) return (await fetch(uploadUrl, { method: 'PUT', headers: BINARY, body: file })).status
  return (await client.request('PUT', uploadUrl.replace('/api', ''), file, BINARY)).status
}

async function upload(client: Client, file: File) {
  const started = await start(client, file)
  assert.equal(started.status, 201)
  assert.ok([200, 204].includes(await send(client, started.body.uploadUrl, file)))
  return started.body.id as string
}

async function read(client: Client, attachment: { url: string }) {
  const { status, body, headers, location } = await client.get(attachment.url.replace('/api', ''))
  if (!location) return { status, body, headers }
  const response = await fetch(location)
  return { status: response.status, body: await response.text(), headers: response.headers }
}

const exists = (id: string) =>
  storage.get(id).then(
    () => true,
    () => false,
  )

describe('attachments', () => {
  test('files come with a comment or a reply, and members can read them', async () => {
    const client = await setUp()
    const name = 'žluťoučký "kůň" & (co).html'
    const attachmentIds = [await upload(client, new File(['hello'], name)), await upload(client, new File(['pixels'], 'shot.PNG'))]
    const commented = await client.post('/issues/ENG-1/comments', { body: 'See', attachmentIds })
    assert.equal(commented.status, 201)
    const comment = commented.body.activity.at(-1)
    assert.deepEqual(
      comment.attachments.map((attachment: { name: string; size: number }) => [attachment.name, attachment.size]),
      [
        [name, 5],
        ['shot.PNG', 6],
      ],
    )

    const { client: member } = await signUpInvited(client)
    const page = await read(member, comment.attachments[0])
    assert.equal(page.body, 'hello')
    assert.equal(page.headers.get('content-type'), 'application/octet-stream')
    assert.equal(page.headers.get('content-disposition'), `attachment;filename*=UTF-8''${encodeURIComponent(name)}`)
    const picture = await read(member, comment.attachments[1])
    assert.equal(picture.body, 'pixels')
    assert.equal(picture.headers.get('content-type'), 'image/png')
    assert.match(picture.headers.get('content-disposition')!, /^inline;/)

    const replied = await client.post('/issues/ENG-1/comments', {
      body: '',
      parentId: comment.id,
      attachmentIds: [await upload(client, new File(['log'], 'a.log'))],
    })
    assert.equal((await read(client, replied.body.activity.at(-1).replies[0].attachments[0])).body, 'log')
  })

  test('an API token can attach files', async () => {
    const client = await setUp()
    const { body: created } = await client.post('/tokens', { name: 'script' })
    const headers = { Authorization: `Bearer ${created.token}`, Origin: '', Cookie: '' }
    const started = await client.request('POST', '/issues/ENG-1/attachments', { name: 'x.txt', size: 1 }, headers)
    assert.equal(started.status, 201)
    const { uploadUrl, id } = started.body
    if (uploadUrl.startsWith('/api/')) {
      assert.equal((await client.request('PUT', uploadUrl.replace('/api', ''), new File(['x'], 'x.txt'), { ...headers, ...BINARY })).status, 204)
    }
    assert.equal((await client.request('POST', '/issues/ENG-1/comments', { body: '', attachmentIds: [id] }, headers)).status, 201)
  })

  test('other workspaces cannot read a file, and nobody can through another issue', async () => {
    const client = await setUp()
    const { body: issue } = await client.post('/issues/ENG-1/comments', { body: '', attachmentIds: [await upload(client, new File(['secret'], 'secret.txt'))] })
    const [attachment] = issue.activity.at(-1).attachments
    const path = attachment.url.replace('/api', '')
    await client.post('/issues', { teamId: issue.teamId, title: 'Other' })

    const outsider = await setUp()
    assert.equal((await outsider.get(path)).status, 404)
    assert.equal((await client.get(path.replace('ENG-1', 'ENG-2'))).status, 404)
    assert.equal((await client.get('/issues/ENG-1/attachments/..%2F..%2Fpackage.json')).status, 404)
    assert.equal((await read(client, attachment)).body, 'secret')
  })

  test('an upload can be used once, and only on its own issue', async () => {
    const client = await setUp()
    const outsider = await setUp()
    const { body: started } = await start(client, { name: 'a.txt', size: 1 })
    const path = `/issues/ENG-1/attachments/${started.id}`
    const comment = { body: '', attachmentIds: [started.id] }

    assert.equal((await outsider.post('/issues/ENG-1/comments', comment)).status, 400)
    assert.equal((await outsider.request('PUT', path, new File(['a'], 'a.txt'), BINARY)).status, 404)
    assert.equal((await client.get(path)).status, 404)
    assert.equal((await client.post('/issues/ENG-1/comments', comment)).status, 201)
    assert.equal((await client.post('/issues/ENG-1/comments', comment)).status, 400)
    assert.equal((await client.request('PUT', path, new File(['b'], 'a.txt'), BINARY)).status, 404)
  })

  test('a file has to have the announced size, which is limited', async () => {
    const client = await setUp()
    assert.equal((await start(client, { name: 'large.bin', size: MAX_ATTACHMENT_BYTES + 1 })).status, 400)
    const { body: started } = await start(client, { name: 'a.txt', size: 1 })
    assert.ok((await send(client, started.uploadUrl, new File(['more'], 'a.txt'))) >= 400)
    assert.equal(await exists(started.id), false)
    const large = new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], 'a.txt')
    assert.equal((await client.request('PUT', `/issues/ENG-1/attachments/${started.id}`, large, { ...BINARY, 'Content-Length': String(large.size) })).status, 413)
  })

  test('deleting the issue deletes its files, and unused uploads go after a week', async () => {
    const client = await setUp()
    const attached = await upload(client, new File(['bye'], 'bye.txt'))
    const { body: issue } = await client.post('/issues/ENG-1/comments', { body: '', attachmentIds: [attached] })
    const unused = await upload(client, new File(['unused'], 'unused.txt'))
    assert.equal((await client.delete('/issues/ENG-1')).status, 204)
    assert.equal(await exists(attached), false)
    assert.equal(await exists(unused), true)

    await client.post('/issues', { teamId: issue.teamId, title: 'Next' })
    await pool.query("update uploads set created_at = now() - interval '8 days' where id = $1", [unused])
    await client.post('/issues/ENG-2/attachments', { name: 'new.txt', size: 1 })
    assert.equal(await exists(unused), false)
  })

  const shown = (issueId: string, id: string) => `![shot](/api/issues/${issueId}/attachments/${id}#10x20)`

  test('a file that a text shows can be read and is kept, also for an issue that is created after it', async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const path = (id: string, of = issue.id) => `/issues/${of}/attachments/${id}`

    const described = await upload(client, new File(['pixels'], 'shot.png'))
    assert.equal((await client.get(path(described))).status, 404)
    assert.equal((await client.patch('/issues/ENG-1', { description: shown(issue.id, described) })).status, 200)
    assert.equal((await read(client, { url: path(described) })).body, 'pixels')
    const commented = await upload(client, new File(['moving'], 'demo.mp4'))
    await client.post('/issues/ENG-1/comments', { body: `See ${shown(issue.id, commented)}` })
    assert.equal((await read(client, { url: path(commented) })).headers.get('content-type'), 'video/mp4')

    const newId = randomUUID()
    const file = new File(['early'], 'early.png')
    const { body: started } = await client.post(`/issues/${newId}/attachments`, { name: file.name, size: file.size })
    assert.ok([200, 204].includes(await send(client, started.uploadUrl, file)))
    await client.post('/issues', { id: newId, teamId: issue.teamId, title: 'New', description: shown(newId, started.id) })
    assert.equal((await read(client, { url: path(started.id, newId) })).body, 'early')

    // Taking it out of the text can be undone, so it stays for longer than those that were never saved.
    await client.patch('/issues/ENG-1', { description: '' })
    await pool.query("update uploads set created_at = now() - interval '8 days'")
    await start(client, { name: 'x', size: 1 })
    assert.equal((await read(client, { url: path(described) })).body, 'pixels')
    await client.delete('/issues/ENG-1')
    assert.deepEqual([await exists(described), await exists(commented), await exists(started.id)], [false, false, true])
  })

  test('a file stays as long as any issue shows it, whatever became of its own', async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const id = await upload(client, new File(['a'], 'a.png'))
    const never = randomUUID()
    const { body: draft } = await client.post(`/issues/${never}/attachments`, { name: 'd.png', size: 1 })
    await send(client, draft.uploadUrl, new File(['d'], 'd.png'))
    await client.post('/issues', { teamId: issue.teamId, title: 'Second', description: shown(issue.id, id) + shown(never, draft.id) })
    await client.post('/issues', { teamId: issue.teamId, title: 'Third' })
    await client.post('/issues/ENG-3/comments', { body: shown(issue.id, id) })
    const readable = async () => (await read(client, { url: `/issues/${issue.id}/attachments/${id}` })).status
    assert.equal((await read(client, { url: `/issues/${never}/attachments/${draft.id}` })).body, 'd')

    for (const key of ['ENG-1', 'ENG-2']) {
      await client.delete(`/issues/${key}`)
      assert.equal(await readable(), 200)
    }
    assert.equal(await exists(draft.id), false)
    await client.delete('/issues/ENG-3')
    assert.deepEqual([await readable(), await exists(id)], [404, false])
  })

  test('a file that a project shows stays without its issue', async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const ids = [await upload(client, new File(['a'], 'a.png')), await upload(client, new File(['b'], 'b.png'))]
    const { body: project } = await client.post('/projects', { name: 'Shows', description: shown(issue.id, ids[0]) })
    await client.patch(`/projects/${project.id}`, { description: ids.map((id) => shown(issue.id, id)).join('') })
    await client.delete('/issues/ENG-1')
    for (const id of ids) assert.equal((await read(client, { url: `/issues/${issue.id}/attachments/${id}` })).status, 200)
  })

  test('a file that a text shows cannot be attached to a comment', async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const id = await upload(client, new File(['a'], 'a.png'))
    await client.post('/issues', { teamId: issue.teamId, title: 'Second', description: shown(issue.id, id) })
    assert.equal((await client.post('/issues/ENG-1/comments', { body: '', attachmentIds: [id] })).status, 400)
    await client.delete('/issues/ENG-1')
    assert.equal((await read(client, { url: `/issues/${issue.id}/attachments/${id}` })).body, 'a')
  })

  test('other workspaces cannot show or read a file, and a kept file cannot be replaced', async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const id = await upload(client, new File(['a'], 'a.png'))
    const outsider = await setUp()
    assert.equal((await outsider.post(`/issues/${issue.id}/attachments`, { name: 'a.png', size: 1 })).status, 404)
    await outsider.patch('/issues/ENG-1', { description: shown(issue.id, id) })
    assert.equal((await client.get(`/issues/${issue.id}/attachments/${id}`)).status, 404)
    await client.patch('/issues/ENG-1', { description: shown(issue.id, id) })
    assert.equal((await outsider.get(`/issues/${issue.id}/attachments/${id}`)).status, 404)
    assert.equal((await client.request('PUT', `/issues/ENG-1/attachments/${id}`, new File(['b'], 'a.png'), BINARY)).status, 404)
  })

  test('browsers can ask for a part of a file, and whether it is still the same', { skip: Boolean(storage.direct) }, async () => {
    const client = await setUp()
    const { body: issue } = await client.get('/issues/ENG-1')
    const id = await upload(client, new File(['0123456789'], 'a.mp4'))
    await client.patch('/issues/ENG-1', { description: shown(issue.id, id) })
    const get = (headers: Record<string, string>) => client.request('GET', `/issues/ENG-1/attachments/${id}`, undefined, headers)
    for (const [range, body, said] of [['bytes=2-4', '234', 'bytes 2-4/10'], ['bytes=7-', '789', 'bytes 7-9/10'], ['bytes=-2', '89', 'bytes 8-9/10'], ['bytes=8-99', '89', 'bytes 8-9/10']]) {
      const part = await get({ Range: range })
      assert.deepEqual([part.status, String(part.body), part.headers.get('content-range'), part.headers.get('content-length')], [206, body, said, String(body.length)])
    }
    for (const range of ['bytes=10-', 'bytes=5-2', 'bytes=-', 'lines=1-2', 'bytes=0-1,3-4']) assert.equal((await get({ Range: range })).status, 200)
    const { headers } = await get({})
    assert.equal((await get({ 'If-None-Match': headers.get('etag')! })).status, 304)
  })
})
