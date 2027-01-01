import { useQueryClient } from '@tanstack/react-query'
import { ApiError, type IssuePatch } from '@/lib/api/client'
import { useIsPublic } from '@/hooks/use-is-public'
import { useSession, viewerIn } from '@/lib/session'
import { createStore } from '@/lib/store'
import { readIssue, useSetRelation, useUpdateListedIssue } from '@/lib/sync'
import { showFailure, showNote } from '@/lib/toasts'
import type { Issue, IssueRef, Named, RelationType } from '@/lib/types'
import { newIssues } from './new-issues'

interface Change {
  issue: Issue
  patch: IssuePatch
}

/** What another issue is to one, as a change left it and as it was before. */
interface RelationChange {
  id: string
  otherId: string
  left: RelationType | null
  before: RelationType | null
}

/** A change that was made, with the issue as that left it, and what would put it back. */
interface Done {
  /** What was changed, e.g. "status of ENG-1". */
  what: string
  /** What would put it back. */
  changes: Change[]
  /** Set instead if it was a relation that was changed. */
  relation?: RelationChange
  viewer: string
  at?: number
  /** When the first of the changes was made that it stands for. */
  since?: number
  /** Set if it makes a change again that was undone. */
  isRedo?: boolean
}

const MOST_REMEMBERED = 50
/** A description is saved whenever someone pauses. With no more time than this in between, that is one change, up to a few minutes of writing. */
const SAME_WRITING = 60_000
const LONGEST_WRITING = 5 * 60_000
let done: Done[] = []

/** Changes that wait for someone to agree that issues become readable for everyone. */
export const publicMove = createStore<{
  what: string
  changes: Change[]
  /** The ones among them that make an issue public. */
  exposing: Change[]
  /** What they undo, if that is what they are for. */
  undoes?: Done
} | null>(null)

export const nameOfIssues = (issues: { key: string }[]) => (issues.length === 1 ? issues[0].key : `${issues.length} issues`)

/** The same fields as in a patch, as they are now. */
const currentValues = (issue: Issue, { confirmPublic: _confirmPublic, descriptionBefore: _before, ...patch }: IssuePatch): IssuePatch =>
  Object.fromEntries((Object.keys(patch) as (keyof typeof patch)[]).map((field) => [field, issue[field]]))

/** People, projects, parents and labels go by their ids. */
const identityOf = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(identityOf).sort().join() : ((value as Partial<Named> | null | undefined)?.id ?? value)

/** Whether nobody has changed the same fields again since. */
export const isAsLeft = ({ issue, patch }: Change, now: Issue) =>
  (Object.keys(patch) as (keyof Issue & keyof IssuePatch)[]).every((field) => identityOf(now[field]) === identityOf(issue[field]))

/** What another issue is to this one, if anything. */
export function relationTo({ blockedBy, blocking, related }: Pick<Issue, 'blockedBy' | 'blocking' | 'related'>, otherId: string): RelationType | null {
  const isIn = (refs: IssueRef[]) => refs.some(({ id }) => id === otherId)
  return isIn(blockedBy) ? 'blocked_by' : isIn(blocking) ? 'blocking' : isIn(related) ? 'related' : null
}

/** Changes one or more issues at once, in a way that can be undone. Asks first if that would make any of them public. */
export function useChangeIssues() {
  const queryClient = useQueryClient()
  const update = useUpdateListedIssue()
  const relate = useSetRelation()
  const isPublic = useIsPublic()
  const me = useSession()?.user

  /** Lets changes be undone. Answers with a way to forget one of them, for when it could not be saved. */
  function remember(changes: Change[], what: string, since = Date.now()) {
    const entry: Done = {
      what,
      viewer: viewerIn(queryClient),
      at: Date.now(),
      since,
      changes: changes.map(({ issue, patch }) => ({ issue: { ...issue, ...patch }, patch: currentValues(issue, patch) })),
    }
    done = [...done, entry].slice(-MOST_REMEMBERED)
    return (id: string) => {
      entry.changes = entry.changes.filter(({ issue }) => issue.id !== id)
      if (entry.changes.length === 0) done = done.filter((one) => one !== entry)
    }
  }

  async function send(changes: Change[], what: string, undoes?: Done) {
    const forget = undoes ? undefined : remember(changes, what)
    done = done.filter((one) => one !== undoes)
    const failed = new Set<string>()
    const hopeless = new Set<string>()
    const refused: Change[] = []
    await Promise.all(
      changes.map((change) => {
        const { issue: { id }, patch } = change
        newIssues.amend(id, patch)
        return update.mutateAsync({ id, patch }).catch((error: unknown) => {
          failed.add(id)
          forget?.(id)
          // The project became public after this page last heard of it.
          if (error instanceof ApiError && error.code === 'confirm_public') refused.push(change)
          // The issue may be gone by now, for example. Trying again would only stand in the way of what came before.
          else if (error instanceof ApiError && error.status >= 400 && error.status < 500) hopeless.add(id)
        })
      }),
    )
    // What could not be undone for now still can be.
    const left = undoes?.changes.filter(({ issue }) => failed.has(issue.id) && !hopeless.has(issue.id)) ?? []
    const rest = undoes && left.length > 0 ? { ...undoes, changes: left } : undefined
    if (rest) done = [...done, rest]
    else if (undoes && failed.size < changes.length) {
      const redo: Done = {
        what,
        viewer: undoes.viewer,
        isRedo: true,
        changes: changes.map(({ issue, patch }) => ({ issue: { ...issue, ...patch } as Issue, patch: currentValues(issue, patch) })),
      }
      showNote(`Undid the change to the ${what}${changes.length < undoes.changes.length ? ', except where it was changed again since' : ''}.`, {
        label: 'Redo',
        run: () => void putBack(redo),
      })
    }
    if (refused.length > 0) publicMove.set({ what, changes: refused, exposing: refused, undoes: rest })
  }

  function sendOrAsk(changes: Change[], what: string, undoes?: Done) {
    const exposing = changes.filter(
      ({ issue, patch }) => isPublic(patch.project) && patch.project?.id !== issue.project?.id,
    )
    if (exposing.length > 0) {
      // Whoever says no can still undo it later.
      if (undoes) done = [...done, undoes]
      publicMove.set({ what, changes, exposing, undoes })
    } else void send(changes, what, undoes)
  }

  /** Undoes a change, but not where the same was changed again since, as that may have been someone else. */
  async function putBack(last: Done) {
    const { what, changes } = last
    try {
      const now = await Promise.all(changes.map(({ issue, patch }) => readIssue(issue.id, { withDescription: patch.description !== undefined })))
      const left = changes.filter((change, index) => now[index] && isAsLeft(change, now[index]))
      if (left.length > 0) sendOrAsk(left, what, last.isRedo ? undefined : last)
      else if (now.some(Boolean)) showNote(`The ${what} was changed again since, so it stays as it is.`)
      else showNote(`The ${what} cannot be put back, as the ${changes.length === 1 ? 'issue was' : 'issues were'} deleted.`)
    } catch {
      if (!last.isRedo) done = [...done, last]
      showFailure(`The change to the ${what} could not be ${last.isRedo ? 'made again' : 'undone'}. Try again.`)
    }
  }

  /** The same for a relation. */
  async function putRelationBack(last: Done, { id, otherId, left, before }: RelationChange) {
    const [now, other] = await Promise.all([readIssue(id), readIssue(otherId)])
    if (!now || !other) return showNote(`The ${last.what} cannot be put back, as one of the issues was deleted.`)
    if (relationTo(now, otherId) !== left) return showNote(`The ${last.what} was changed again since, so it stays as it is.`)
    try {
      await relate.mutateAsync({ id, otherId, type: before })
      showNote(`Undid the change to the ${last.what}.`)
    } catch (error) {
      if (!(error instanceof ApiError && error.status >= 400 && error.status < 500)) done = [...done, last]
    }
  }

  return {
    change: (changes: Change[], what: string) => sendOrAsk(changes, what),
    /** Or to nobody, if they are all mine. */
    assignToMe(issues: Issue[]) {
      if (!me) return
      const assignee = issues.every((issue) => issue.assignee?.id === me.id) ? null : { id: me.id, name: me.name }
      sendOrAsk(issues.map((issue) => ({ issue, patch: { assignee } })), `assignee of ${nameOfIssues(issues)}`)
    },
    /** One change that cannot make anything public. Its promise is broken if it could not be saved. */
    async save(change: Change, what: string) {
      const last = done.at(-1)
      const goesOn =
        change.patch.description !== undefined &&
        last?.what === what &&
        last.viewer === viewerIn(queryClient) &&
        Date.now() - (last.at ?? 0) < SAME_WRITING &&
        Date.now() - (last.since ?? 0) < LONGEST_WRITING &&
        isAsLeft(last.changes[0], change.issue)
      if (goesOn) done = done.slice(0, -1)
      const forget = remember([goesOn ? { ...change, issue: { ...change.issue, ...last.changes[0].patch } as Issue } : change], what, goesOn ? last.since : undefined)
      newIssues.amend(change.issue.id, change.patch)
      try {
        await update.mutateAsync({ id: change.issue.id, patch: change.patch })
      } catch (error) {
        forget(change.issue.id)
        // Unless that was refused too.
        if (goesOn && last.changes.length > 0) done = [...done, last]
        throw error
      }
    },
    /** Says what another issue is to this one, or with null that it is nothing any more. */
    setRelation(issue: Issue, other: { id: string; key: string }, type: RelationType | null) {
      const before = relationTo(issue, other.id)
      if (before === type) return
      const entry: Done = {
        what: `relation between ${issue.key} and ${other.key}`,
        changes: [],
        relation: { id: issue.id, otherId: other.id, left: type, before },
        viewer: viewerIn(queryClient),
      }
      done = [...done, entry].slice(-MOST_REMEMBERED)
      relate.mutateAsync({ id: issue.id, otherId: other.id, type }).catch(() => {
        done = done.filter((one) => one !== entry)
      })
    },
    /** For changes that are saved elsewhere. */
    remember,
    confirmPublicMove() {
      const waiting = publicMove.get()
      publicMove.set(null)
      if (!waiting) return
      const { changes, exposing, what, undoes } = waiting
      void send(
        changes.map((one) => (exposing.includes(one) ? { ...one, patch: { ...one.patch, confirmPublic: true } } : one)),
        what,
        undoes,
      )
    },
    /** For what cannot be undone: undo then says so, rather than taking back what came before it. Answers with a way to forget it, for when it failed. */
    rememberFinal(what: string) {
      const entry: Done = { what, changes: [], viewer: viewerIn(queryClient) }
      done = [...done, entry]
      return () => {
        done = done.filter((one) => one !== entry)
      }
    },
    /** Puts back what was changed last. False if there is nothing left to undo. */
    undo() {
      const last = done.at(-1)
      if (!last || last.viewer !== viewerIn(queryClient)) return false
      done = done.slice(0, -1)
      if (last.relation) return void putRelationBack(last, last.relation)
      if (last.changes.length === 0) return showNote(last.what)
      void putBack(last)
    },
  }
}
