/**
 * Looks for new releases of Sprout, to tell administrators. Asks GitHub about once a day, and sends nothing about this
 * installation along. An administrator can turn it off.
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db/client.ts'
import { instanceSettings } from './db/schema.ts'
import { type OutboundResponse, outboundRequest } from './outbound.ts'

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

/** Its tag. Null if there is none yet, or its tag is not a version. */
async function readLatest(ask: () => Promise<Answer>) {
  const { status, body } = await ask()
  if (status === 404) return null
  if (status !== 200) throw new Error(`GitHub answered with status ${status}.`)
  const tag = releaseBody.parse(JSON.parse(body.toString())).tag_name
  const version = parseVersion(tag)
  return version && !version.isPrerelease ? tag : null
}

/** Asks for the latest release if that is due. Returns whether it did: another instance may be doing it. */
export async function checkForRelease(ask: () => Promise<Answer> = askGitHub): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Held until the transaction is over.
    const { rows } = await tx.execute(sql`select pg_try_advisory_xact_lock(${RELEASE_LOCK}) as locked`)
    if (!rows[0].locked) return false
    const [before] = await tx.select().from(instanceSettings)
    if (before?.checkForReleases === false) return false
    const checkedAt = before?.releasesCheckedAt ?? null
    if (checkedAt && checkedAt.getTime() > Date.now() - DAY_MS) return false

    const latestRelease = await readLatest(ask)
    const found = { releasesCheckedAt: new Date(), latestRelease, latestReleaseIsNews: before?.latestReleaseIsNews ?? false }
    if (latestRelease !== (before?.latestRelease ?? null)) {
      const [latest, previous] = [latestRelease, before?.latestRelease].map((tag) => (tag ? parseVersion(tag) : null))
      // What is there at the first check may be what already runs here, and an older one follows when a release is withdrawn.
      found.latestReleaseIsNews = checkedAt !== null && latest !== null && (previous === null || isNewer(latest, previous))
    }
    await tx.insert(instanceSettings).values({ id: 1, ...found }).onConflictDoUpdate({ target: instanceSettings.id, set: found })
    return true
  })
}

/**
 * The release that this installation can be updated to, if there is one. An installation that does not know its own
 * version, such as one built from source, goes by whether the release came out after its first check.
 */
export async function newRelease(running = process.env.SPROUT_VERSION ?? '') {
  const [settings] = await db.select().from(instanceSettings)
  if (!settings?.checkForReleases || !settings.latestRelease) return null
  const tag = settings.latestRelease
  const latest = parseVersion(tag)
  if (!latest) return null
  const current = parseVersion(running)
  if (current ? !isNewer(latest, current) : !settings.latestReleaseIsNews) return null
  return { version: latest.numbers.join('.'), url: `https://github.com/${REPOSITORY}/releases/tag/${encodeURIComponent(tag)}` }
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
