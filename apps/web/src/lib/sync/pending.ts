/**
 * What was changed here and the copy does not have yet. It lies on top of the rows and never touches them, so
 * taking one change back leaves every other in place, whatever came in between.
 */
import type { Attachment } from '@/lib/types'
import { type AnyRow, type Entity, type Rows, forEntities } from './rows'
import { share } from './share'

/** What an effect cannot know when it is made. */
export interface Names {
  /** The key of an issue that is being created. */
  keyOf: (id: string) => string
  /** The id the API gave something that was shown before it had one. */
  real: (id: string) => string
}

/** What a row becomes. Undefined, before or after: there is none. */
export interface Effect {
  entity: Entity
  id: string
  change: (row: AnyRow | undefined, names: Names) => AnyRow | undefined
}

export const effect = <E extends Entity>(
  entity: E,
  id: string,
  change: (row: Rows[E] | undefined, names: Names) => Rows[E] | undefined,
): Effect => ({ entity, id, change: change as Effect['change'] })

/** Changes a row, if it is still there. */
export const patch = <E extends Entity>(entity: E, id: string, change: (row: Rows[E], names: Names) => Partial<Rows[E]>) =>
  effect(entity, id, (row, names) => row && { ...row, ...change(row, names) })

export interface PendingComment {
  id: string
  body: string
  attachments: Attachment[]
  parentId?: string
}

/** What is not in any row, as it is read from an issue's own endpoint. */
export interface PendingText {
  description?: string
  comments: PendingComment[]
}

export interface Creation {
  id: string
  teamId: string
  /** Null until the API has said which it got. */
  number: number | null
}

/** One change. Later ones lie on top of earlier ones. */
export interface Layer {
  effects: Effect[]
  creation?: Creation
  text?: { issueId: string; description?: string; comment?: PendingComment }
  /** Null until the API has answered. */
  answer: {
    /** The copy has it from this version on. Null if the API did not say. */
    version: number | null
    epoch: string | undefined
    /** When it came, on the clock of the copy. */
    at: number
  } | null
}

/**
 * The keys of issues that are being created, in the order in which that began: the team's next number, plus one
 * for each that will come before. The API's own numbers replace them.
 */
export function guessKeys(creations: Creation[], teamOf: (id: string) => Pick<Rows['team'], 'key' | 'nextIssueNumber'> | undefined) {
  const next = new Map<string, number>()
  const keys = new Map<string, string>()
  for (const { id, teamId, number } of creations) {
    const team = teamOf(teamId)
    const free = next.get(teamId) ?? team?.nextIssueNumber ?? 1
    keys.set(id, `${team?.key ?? '?'}-${number ?? free}`)
    next.set(teamId, Math.max(free, (number ?? free) + 1))
  }
  return keys
}

export type Overlay = Record<Entity, Map<string, AnyRow | undefined>>

export const emptyOverlay = (): Overlay => forEntities(() => new Map())

/** The rows that changes lie on, with those on top. What comes out as it was `before` stays the same object. */
export function layOver(
  layers: Layer[],
  rowOf: (entity: Entity, id: string) => AnyRow | undefined,
  before: Overlay,
  real: (id: string) => string,
): Overlay {
  // The rows can have an issue before the answer to its creation arrives.
  const creations = layers.flatMap(({ creation }) => (creation && !rowOf('issue', creation.id) ? { ...creation, teamId: real(creation.teamId) } : []))
  const overlay = emptyOverlay()
  // The team may be on its way as well.
  const teamOf = (id: string) => (overlay.team.get(id) ?? rowOf('team', id)) as Rows['team'] | undefined
  const names: Names = { real, keyOf: (id) => guessKeys(creations, teamOf).get(id) ?? '?' }
  for (const { effects } of layers) {
    for (const { entity, id: shown, change } of effects) {
      const id = real(shown)
      const rows = overlay[entity]
      rows.set(id, change(rows.has(id) ? rows.get(id) : rowOf(entity, id), names))
    }
  }
  for (const [entity, rows] of Object.entries(overlay) as [Entity, Overlay[Entity]][]) {
    for (const [id, row] of rows) rows.set(id, share(before[entity].get(id) ?? rowOf(entity, id), row))
  }
  return overlay
}

/** What was written about each issue. */
export function textsOf(layers: Layer[]) {
  const texts = new Map<string, PendingText>()
  for (const { text } of layers) {
    if (!text) continue
    const { description, comments } = texts.get(text.issueId) ?? { comments: [] }
    texts.set(text.issueId, {
      description: text.description ?? description,
      comments: text.comment ? [...comments, text.comment] : comments,
    })
  }
  return texts
}
