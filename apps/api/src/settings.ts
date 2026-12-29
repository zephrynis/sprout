import { isNotNull } from 'drizzle-orm'
import { db } from './db/client.ts'
import { instanceSettings, projects } from './db/schema.ts'
import { lockHeads } from './sync/heads.ts'

export interface Settings {
  allowSignUp: boolean
  allowPasswordSignIn: boolean
  allowPublicProjects: boolean
  checkForReleases: boolean
}

const DEFAULTS: Settings = { allowSignUp: true, allowPasswordSignIn: true, allowPublicProjects: false, checkForReleases: true }

const columns = {
  allowSignUp: instanceSettings.allowSignUp,
  allowPasswordSignIn: instanceSettings.allowPasswordSignIn,
  allowPublicProjects: instanceSettings.allowPublicProjects,
  checkForReleases: instanceSettings.checkForReleases,
}

/** The instance's settings. The row only exists once an administrator has changed something. */
export async function getSettings(): Promise<Settings> {
  const [row] = await db.select(columns).from(instanceSettings)
  return row ?? DEFAULTS
}

export async function updateSettings(changes: Partial<Settings>): Promise<Settings> {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .insert(instanceSettings)
      .values({ id: 1, ...DEFAULTS, ...changes })
      // Only what was changed, so that two changes at once do not undo each other.
      .onConflictDoUpdate({ target: instanceSettings.id, set: { id: 1, ...changes } })
      .returning(columns)
    // So that allowing it again later does not publish anything by itself.
    if (!next.allowPublicProjects) {
      const hidden = await tx
        .update(projects)
        .set({ publicSince: null, publishedById: null })
        .where(isNotNull(projects.publicSince))
        .returning({ workspaceId: projects.workspaceId })
      await lockHeads(tx, hidden.map(({ workspaceId }) => workspaceId))
    }
    return next
  })
}
