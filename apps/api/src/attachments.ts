/** Files attached to comments, or shown within a text. They are kept in an S3-compatible bucket if one is set, otherwise in a folder. */
import { openAsBlob } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AwsClient, AwsV4Signer } from 'aws4fetch'
import { type Column, and, eq, exists, inArray, like, lt, ne, notExists, or, sql } from 'drizzle-orm'
import { type Person, seesProject, seesTeam } from './access.ts'
import type { Transaction } from './connections/lock.ts'
import { db } from './db/client.ts'
import { type Attachment, issueEvents, issues, projects, uploads } from './db/schema.ts'
import { ApiError, notFound } from './http.ts'

/** The web app checks the same limit. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** A text can be left open for a while before it is sent. */
const KEEP_UPLOADS_MS = 7 * 24 * 60 * 60 * 1000
const LINK_SECONDS = 5 * 60
/** Browsers load a video bit by bit from the same link, also after a break. */
const VIDEO_LINK_SECONDS = 6 * 60 * 60

interface Range {
  start: number
  end: number
}

interface Storage {
  put(id: string, file: Blob): Promise<void>
  /** With a `range`, only from its first to its last byte. */
  get(id: string, range?: Range | null): Promise<Blob | ReadableStream>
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
    async get(id, range) {
      try {
        const file = await openAsBlob(join(path, id))
        return range ? file.slice(range.start, range.end + 1) : file
      } catch {
        throw notFound('Attachment')
      }
    },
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
  const send = async (method: string, id: string, init?: RequestInit) => {
    const response = await client.fetch(url + id, { method, ...init })
    if (method === 'GET' && response.status === 404) throw notFound('Attachment')
    if (!response.ok) throw new Error(`The bucket answered ${response.status} to ${method}: ${await response.text()}`)
    return response
  }
  const link = async (method: string, id: string, query: Record<string, string>, headers?: Record<string, string>, seconds = LINK_SECONDS) => {
    const address = `${url}${id}?${new URLSearchParams({ ...query, 'X-Amz-Expires': String(seconds) })}`
    const signed = await new AwsV4Signer({ ...access, method, url: address, headers, signQuery: true, allHeaders: true }).sign()
    return signed.url.href
  }
  return {
    put: async (id, file) => void (await send('PUT', id, { body: file })),
    get: async (id, range) => (await send('GET', id, range ? { headers: { Range: `bytes=${range.start}-${range.end}` } } : {})).body!,
    remove: async (id) => void (await send('DELETE', id)),
    direct:
      setting('SPROUT_S3_DIRECT') === 'true'
        ? {
            // With its size signed, the bucket refuses a file of any other.
            uploadUrl: (id, size) => link('PUT', id, {}, { 'Content-Length': String(size) }),
            downloadUrl: (id, type, disposition) =>
              link(
                'GET',
                id,
                { 'response-content-type': type, 'response-content-disposition': disposition, 'response-cache-control': 'private, no-store' },
                undefined,
                type.startsWith('video/') ? VIDEO_LINK_SECONDS : LINK_SECONDS,
              ),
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

/** Makes room for a file that a text or comment of the issue is going to have. Returns its ID. */
export async function startUpload(workspaceId: string, issueId: string, file: { name: string; size: number }) {
  // Those whose text was never saved.
  const unused = and(eq(uploads.isKept, false), lt(uploads.createdAt, new Date(Date.now() - KEEP_UPLOADS_MS)))
  await removeFiles(await db.delete(uploads).where(unused).returning({ id: uploads.id }))
  const [upload] = await db.insert(uploads).values({ workspaceId, issueId, ...file }).returning({ id: uploads.id })
  return upload.id
}

/** Hands uploaded files over to a comment on the issue. Each can only be used once, and not if a text shows it. */
export async function claimUploads(tx: Transaction, issueId: string, ids: string[]): Promise<Attachment[]> {
  if (ids.length === 0) return []
  const claimed = await tx
    .delete(uploads)
    .where(and(eq(uploads.issueId, issueId), inArray(uploads.id, ids), eq(uploads.isKept, false)))
    .returning({ id: uploads.id, name: uploads.name, size: uploads.size })
  return ids.map((id) => {
    const file = claimed.find((candidate) => candidate.id === id)
    if (!file) throw new ApiError(400, 'invalid_request', 'attachmentIds: an upload does not exist, or was already used.')
    return file
  })
}

const SHOWN = /\/api\/issues\/[^/\s]+\/attachments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/gi

/** The files that a text shows, such as `![shot.png](/api/issues/<id>/attachments/<id>)`. */
const shownIn = (text: string) => Array.from(text.matchAll(SHOWN), ([, id]) => id.toLowerCase())

/** Keeps the uploads that a text shows. They can come from another issue, or from one that was never created. */
export async function keepUploads(tx: Transaction, workspaceId: string, text: string) {
  const ids = shownIn(text)
  if (ids.length === 0) return
  await tx
    .update(uploads)
    .set({ isKept: true })
    .where(and(eq(uploads.workspaceId, workspaceId), inArray(uploads.id, ids), eq(uploads.isKept, false)))
}

/** A kept file, for whoever sees the issue it was uploaded to or any text that shows it. */
export async function findShown(who: Person, id: string) {
  const shows = (text: Column) => like(text, `%/attachments/${id}%`)
  const isSeen = and(eq(issues.workspaceId, who.workspaceId), seesTeam(who, issues.teamId))
  const [file] = await db
    .select({ name: uploads.name, size: uploads.size })
    .from(uploads)
    .where(
      and(
        eq(uploads.id, id),
        eq(uploads.workspaceId, who.workspaceId),
        eq(uploads.isKept, true),
        // The first is quick and nearly always enough. The others read every text.
        or(
          exists(db.select({ id: issues.id }).from(issues).where(and(eq(issues.id, uploads.issueId), isSeen))),
          exists(db.select({ id: issues.id }).from(issues).where(and(isSeen, shows(issues.description)))),
          exists(
            db
              .select({ id: issueEvents.id })
              .from(issueEvents)
              .innerJoin(issues, eq(issues.id, issueEvents.issueId))
              .where(and(isSeen, shows(issueEvents.body))),
          ),
          exists(
            db
              .select({ id: projects.id })
              .from(projects)
              .where(and(eq(projects.workspaceId, who.workspaceId), seesProject(who), shows(projects.description))),
          ),
        ),
      ),
    )
  return file
}

/** Lets go of what only this issue shows, with all its texts, before it is deleted. Returns the files to remove. */
export async function releaseUploads(tx: Transaction, workspaceId: string, issueId: string, texts: string[]) {
  const ids = texts.flatMap(shownIn)
  const isWithoutIssue = notExists(tx.select({ id: issues.id }).from(issues).where(eq(issues.id, uploads.issueId)))
  const candidates = await tx
    .select({ id: uploads.id })
    .from(uploads)
    .where(
      and(
        eq(uploads.workspaceId, workspaceId),
        eq(uploads.isKept, true),
        or(eq(uploads.issueId, issueId), ids.length > 0 ? and(inArray(uploads.id, ids), isWithoutIssue) : undefined),
      ),
    )
  if (candidates.length === 0) return []
  // Read once for all of them, and only what shows any file.
  const isOther = and(eq(issues.workspaceId, workspaceId), ne(issues.id, issueId))
  const showing = await tx
    .select({ text: issues.description })
    .from(issues)
    .where(and(isOther, like(issues.description, '%/attachments/%')))
    .unionAll(
      tx
        .select({ text: sql<string>`${issueEvents.body}`.as('text') })
        .from(issueEvents)
        .innerJoin(issues, eq(issues.id, issueEvents.issueId))
        .where(and(isOther, like(issueEvents.body, '%/attachments/%'))),
    )
    .unionAll(
      tx
        .select({ text: projects.description })
        .from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), like(projects.description, '%/attachments/%'))),
    )
  const stillShown = new Set(showing.flatMap(({ text }) => shownIn(text)))
  const unused = candidates.filter(({ id }) => !stillShown.has(id))
  if (unused.length > 0) await tx.delete(uploads).where(inArray(uploads.id, unused.map(({ id }) => id)))
  return unused
}

/** The part of a file that a request asks for. Browsers need this to play videos. Null if it wants all of it. */
export function rangeOf(header: string | undefined, size: number): Range | null {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? []
  if (!from && !to) return null
  const start = from ? Number(from) : Math.max(0, size - Number(to))
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1
  return start <= end ? { start, end } : null
}
