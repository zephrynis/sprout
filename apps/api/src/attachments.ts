/** Files attached to comments. They are kept in an S3-compatible bucket if one is set, otherwise in a folder. */
import { openAsBlob } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AwsClient, AwsV4Signer } from 'aws4fetch'
import { and, eq, inArray, lt } from 'drizzle-orm'
import type { Transaction } from './connections/lock.ts'
import { db } from './db/client.ts'
import { type Attachment, uploads } from './db/schema.ts'
import { ApiError } from './http.ts'

/** The web app checks the same limit. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

const KEEP_UPLOADS_MS = 24 * 60 * 60 * 1000
const LINK_SECONDS = 5 * 60

interface Storage {
  put(id: string, file: Blob): Promise<void>
  get(id: string): Promise<Blob | ReadableStream>
  /** Succeeds if there is no such file. */
  remove(id: string): Promise<void>
  /** Set if browsers exchange files with the bucket themselves, at addresses that soon stop working. */
  direct?: {
    uploadUrl(id: string, size: number): Promise<string>
    downloadUrl(id: string, type: string, disposition: string): Promise<string>
  }
}

// Compose passes a variable that is not set as an empty string.
const setting = (name: string) => process.env[name]?.trim() || undefined

function folder(path: string): Storage {
  return {
    async put(id, file) {
      await mkdir(path, { recursive: true })
      await writeFile(join(path, id), file.stream())
    },
    get: async (id) => openAsBlob(join(path, id)),
    remove: (id) => rm(join(path, id), { force: true }),
  }
}

function bucket(url: string): Storage {
  const accessKeyId = setting('SPROUT_S3_ACCESS_KEY_ID')
  const secretAccessKey = setting('SPROUT_S3_SECRET_ACCESS_KEY')
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('SPROUT_S3_URL also needs SPROUT_S3_ACCESS_KEY_ID and SPROUT_S3_SECRET_ACCESS_KEY.')
  }
  // The web server allows browsers what is below this address, which without the slash is nothing.
  if (!url.endsWith('/')) throw new Error('SPROUT_S3_URL has to end with a slash.')

  const access = { accessKeyId, secretAccessKey, region: setting('SPROUT_S3_REGION'), service: 's3' }
  const client = new AwsClient({ ...access, retries: 2 })
  const send = async (method: string, id: string, body?: Blob) => {
    const response = await client.fetch(url + id, { method, body })
    if (!response.ok) throw new Error(`The bucket answered ${response.status} to ${method}: ${await response.text()}`)
    return response
  }
  const link = async (method: string, id: string, query: Record<string, string>, headers?: Record<string, string>) => {
    const address = `${url}${id}?${new URLSearchParams({ ...query, 'X-Amz-Expires': String(LINK_SECONDS) })}`
    const signed = await new AwsV4Signer({ ...access, method, url: address, headers, signQuery: true, allHeaders: true }).sign()
    return signed.url.href
  }
  return {
    put: async (id, file) => void (await send('PUT', id, file)),
    get: async (id) => (await send('GET', id)).body!,
    remove: async (id) => void (await send('DELETE', id)),
    direct:
      setting('SPROUT_S3_DIRECT') === 'true'
        ? {
            // With its size signed, the bucket refuses a file of any other.
            uploadUrl: (id, size) => link('PUT', id, {}, { 'Content-Length': String(size) }),
            downloadUrl: (id, type, disposition) =>
              link('GET', id, { 'response-content-type': type, 'response-content-disposition': disposition, 'response-cache-control': 'private, no-store' }),
          }
        : undefined,
  }
}

const bucketUrl = setting('SPROUT_S3_URL')
export const storage = bucketUrl ? bucket(bucketUrl) : folder(setting('SPROUT_ATTACHMENTS_DIR') ?? 'data/attachments')

/** For files that nothing refers to any more, so one that cannot be removed is only logged. */
export async function removeFiles(files: Pick<Attachment, 'id'>[]) {
  const results = await Promise.allSettled(files.map(({ id }) => id && storage.remove(id)))
  for (const result of results) if (result.status === 'rejected') console.error(result.reason)
}

/** Makes room for a file that a comment on the issue is going to have. Returns its ID. */
export async function startUpload(issueId: string, file: { name: string; size: number }) {
  // Those whose comment was never sent.
  await removeFiles(await db.delete(uploads).where(lt(uploads.createdAt, new Date(Date.now() - KEEP_UPLOADS_MS))).returning({ id: uploads.id }))
  const [upload] = await db.insert(uploads).values({ issueId, ...file }).returning({ id: uploads.id })
  return upload.id
}

/** Hands uploaded files over to a comment on the issue. Each can only be used once. */
export async function claimUploads(tx: Transaction, issueId: string, ids: string[]): Promise<Attachment[]> {
  if (ids.length === 0) return []
  const claimed = await tx
    .delete(uploads)
    .where(and(eq(uploads.issueId, issueId), inArray(uploads.id, ids)))
    .returning({ id: uploads.id, name: uploads.name, size: uploads.size })
  return ids.map((id) => {
    const file = claimed.find((candidate) => candidate.id === id)
    if (!file) throw new ApiError(400, 'invalid_request', 'attachmentIds: an upload does not exist, or was already used.')
    return file
  })
}
