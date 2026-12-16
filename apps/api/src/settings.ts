import { db } from './db/client.ts'
import { instanceSettings } from './db/schema.ts'

export interface Settings {
  allowSignUp: boolean
  allowPasswordSignIn: boolean
}

const DEFAULTS: Settings = { allowSignUp: true, allowPasswordSignIn: true }

/** The instance's settings. The row only exists once an administrator has changed something. */
export async function getSettings(): Promise<Settings> {
  const [row] = await db
    .select({
      allowSignUp: instanceSettings.allowSignUp,
      allowPasswordSignIn: instanceSettings.allowPasswordSignIn,
    })
    .from(instanceSettings)
  return row ?? DEFAULTS
}

export async function updateSettings(changes: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...changes }
  await db
    .insert(instanceSettings)
    .values({ id: 1, ...next })
    .onConflictDoUpdate({ target: instanceSettings.id, set: next })
  return next
}
