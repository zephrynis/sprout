/**
 * Tells administrators when there is a new release of Sprout. Asks GitHub about once a day, and sends nothing about
 * this installation along. An administrator can turn it off.
 */
import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db/client.ts'
import { instanceSettings, notifications, releases, sessions, users, workspaceMembers } from './db/schema.ts'
import { type OutboundResponse, outboundRequest } from './outbound.ts'
import { lockHeads } from './sync/heads.ts'

const REPOSITORY = 'zephrynis/sprout'
const API = 'https://api.github.com'
/** Any fixed number: every API instance asks Postgres for the same lock by using it. */
const RELEASE_LOCK = 7_776_879
const DAY_MS = 24 * 60 * 60_000
/** More often than daily, so that a restart does not skip a day and a failure is soon made up for. */
const LOOK_EVERY_MS = 60 * 60_000

const releaseBody = z.object({ tag_name: z.string() })

/** The numbers of `1.2.3` or `v1.2.3`, and whether it comes before that release, as `1.2.3-rc.1` does. Null for anything else. */
export function parseVersion(text: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i.exec(text.trim())
  return match && { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], isPrerelease: match[4] !== undefined }
}

type Version = NonNullable<ReturnType<typeof parseVersion>>
type Answer = Pick<OutboundResponse, 'status' | 'body'>

/** Whether `a` comes after `b`. Of two prereleases of the same version, neither does. */
export function isNewer(a: Version, b: Version) {
  for (const [index, number] of a.numbers.entries()) {
    if (number !== b.numbers[index]) return number > b.numbers[index]
  }
  return b.isPrerelease && !a.isPrerelease
}

/** The latest release that is neither a draft nor a prerelease. */
const askGitHub = () =>
  outboundRequest(
    `${API}/repos/${REPOSITORY}/releases/latest`,
    { origins: [API], allowPrivateNetwork: false },
    { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } },
  )

/** Null if there is none yet, or its tag is not a version. */
async function readLatest(ask: () => Promise<Answer>) {
  const { status, body } = await ask()
  if (status === 404) return null
  if (status !== 200) throw new Error(`GitHub answered with status ${status}.`)
  const tag = releaseBody.parse(JSON.parse(body.toString())).tag_name
  const version = parseVersion(tag)
  if (!version || version.isPrerelease) return null
  return { ...version, name: version.numbers.join('.'), url: `https://github.com/${REPOSITORY}/releases/tag/${encodeURIComponent(tag)}` }
}

/**
 * Asks for the latest release if that is due, and tells every administrator if it is new. Returns how many were told,
 * or null if it was not due, or another instance is doing it.
 *
 * An installation that does not know its own version, such as one built from source, cannot tell whether the release
 * that is there at its first check is news. It only hears of those that come out later.
 */
export async function checkForRelease(ask: () => Promise<Answer> = askGitHub, running = process.env.SPROUT_VERSION ?? ''): Promise<number | null> {
  return db.transaction(async (tx) => {
    // Held until the transaction is over.
    const { rows } = await tx.execute(sql`select pg_try_advisory_xact_lock(${RELEASE_LOCK}) as locked`)
    if (!rows[0].locked) return null
    const [settings] = await tx
      .select({ isOn: instanceSettings.checkForReleases, checkedAt: instanceSettings.releasesCheckedAt })
      .from(instanceSettings)
    if (settings?.isOn === false) return null
    const checkedAt = settings?.checkedAt ?? null
    if (checkedAt && checkedAt.getTime() > Date.now() - DAY_MS) return null

    const latest = await readLatest(ask)
    const now = new Date()
    await tx
      .insert(instanceSettings)
      .values({ id: 1, releasesCheckedAt: now })
      .onConflictDoUpdate({ target: instanceSettings.id, set: { releasesCheckedAt: now } })
    if (!latest) return 0

    // A fix for an older version can be the latest release for a while. That is no news to anyone who heard of a newer one.
    const heardOf = (await tx.select({ version: releases.version }).from(releases)).flatMap(({ version }) => parseVersion(version) ?? [])
    if (!heardOf.every((version) => isNewer(latest, version))) return 0
    const [release] = await tx.insert(releases).values({ version: latest.name, url: latest.url }).returning({ id: releases.id })

    const current = parseVersion(running)
    if (current ? !isNewer(latest, current) : checkedAt === null) return 0

    // Once for each of them, in the workspace they used last: an inbox belongs to one.
    const admins = await tx
      .selectDistinctOn([users.id], { userId: users.id, workspaceId: workspaceMembers.workspaceId })
      .from(users)
      .innerJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
      .leftJoin(sessions, and(eq(sessions.userId, users.id), eq(sessions.workspaceId, workspaceMembers.workspaceId)))
      .where(eq(users.isAdmin, true))
      .orderBy(users.id, sql`${sessions.lastActiveAt} desc nulls last`, desc(workspaceMembers.createdAt), workspaceMembers.workspaceId)
    if (admins.length === 0) return 0
    await tx.insert(notifications).values(admins.map((admin) => ({ ...admin, releaseId: release.id, type: 'release' as const })))
    await lockHeads(tx, admins.map(({ workspaceId }) => workspaceId))
    return admins.length
  })
}

export function startReleaseChecks() {
  const run = () => {
    checkForRelease().catch((error: unknown) =>
      console.error('Checking for a new release of Sprout failed:', error instanceof Error ? error.message : error),
    )
  }
  run()
  setInterval(run, LOOK_EVERY_MS).unref()
}
