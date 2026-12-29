/** Uses a folder, or the bucket that SPROUT_S3_URL and the settings beside it name. */
import assert from 'node:assert/strict'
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

  test('deleting the issue deletes its files, and unused uploads go after a day', async () => {
    const client = await setUp()
    const attached = await upload(client, new File(['bye'], 'bye.txt'))
    const { body: issue } = await client.post('/issues/ENG-1/comments', { body: '', attachmentIds: [attached] })
    const unused = await upload(client, new File(['unused'], 'unused.txt'))
    assert.equal((await client.delete('/issues/ENG-1')).status, 204)
    assert.equal(await exists(attached), false)
    assert.equal(await exists(unused), true)

    await client.post('/issues', { teamId: issue.teamId, title: 'Next' })
    await pool.query("update uploads set created_at = now() - interval '25 hours' where id = $1", [unused])
    await client.post('/issues/ENG-2/attachments', { name: 'new.txt', size: 1 })
    assert.equal(await exists(unused), false)
  })
})
