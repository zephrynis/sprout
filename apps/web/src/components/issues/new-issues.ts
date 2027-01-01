/**
 * New issues on their way to the API. The dialog they were written in is closed by then and its page may be gone,
 * so this keeps what was typed until they are saved.
 */
import { useSyncExternalStore } from 'react'
import type { IssueDraft, IssuePatch } from '@/lib/api/client'
import { given } from '@/lib/given'
import { createStore } from '@/lib/store'
import type { Issue, Named } from '@/lib/types'

export type NewDraft = IssueDraft & { id: string }

export interface NewIssue {
  draft: NewDraft
  /** Who wrote it, and in which workspace. */
  viewer: string
}

export interface RefusedIssue extends NewIssue {
  error: Error
}

export function createNewIssues() {
  const sending = new Map<string, NewIssue>()
  let refused: RefusedIssue[] = []
  const listeners = new Set<() => void>()
  const tell = () => {
    for (const listener of listeners) listener()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** As long as this is so, the key it shows is a guess. */
    isBeingCreated: (id: string) => sending.has(id),
    /** What an issue is opened by: its key, or its id as long as the key is a guess. */
    addressOf: ({ id, key }: { id: string; key: string }) => (sending.has(id) ? id : key),
    /** One at a time, the first one first. */
    refused: (viewer: string) => refused.find((issue) => issue.viewer === viewer) ?? null,
    discard(id: string) {
      refused = refused.filter(({ draft }) => draft.id !== id)
      tell()
    },

    /**
     * Answers with null as soon as the issue is shown, or with why it never was, such as without a connection. If
     * it is refused later, it is among those that were.
     */
    async send(issue: NewIssue, create: (draft: NewDraft) => Promise<unknown>): Promise<Error | null> {
      const { id } = issue.draft
      sending.set(id, issue)
      tell()
      const outcome = create(issue.draft).then(
        () => null,
        (error: Error) => error,
      )
      const finish = () => {
        sending.delete(id)
        tell()
      }
      const atOnce = await Promise.race([outcome, new Promise<null>((resolve) => setTimeout(resolve, 0, null))])
      if (atOnce) {
        finish()
        return atOnce
      }
      void outcome.then((error) => {
        if (error) refused = [...refused, { ...sending.get(id)!, error }]
        finish()
      })
      return null
    },

    /** What is changed on an issue that is not saved yet belongs to what was typed. */
    amend(id: string, { confirmPublic: _confirmPublic, descriptionBefore: _before, ...patch }: IssuePatch) {
      const issue = sending.get(id)
      if (!issue) return
      sending.set(id, { ...issue, draft: { ...issue.draft, ...given(patch) } })
    },
  }
}

export const newIssues = createNewIssues()

/** Whether someone is writing a new issue, which one that was refused must not get in the way of. */
export const isWriting = createStore(false)

export function useIsBeingCreated(id: string | undefined) {
  const read = () => id !== undefined && newIssues.isBeingCreated(id)
  return useSyncExternalStore(newIssues.subscribe, read, read)
}

export function useRefusedIssue(viewer: string) {
  const read = () => newIssues.refused(viewer)
  return useSyncExternalStore(newIssues.subscribe, read, read)
}

/** `newIssues.addressOf` that follows it. */
export function useIssueAddress({ id, key }: { id?: string; key: string }) {
  return useIsBeingCreated(id) && id ? id : key
}

const isSame = (a: Named | null | undefined, b: Named | null | undefined) => (a?.id ?? null) === (b?.id ?? null)
const idsOf = (labels: Named[] = []) => labels.map(({ id }) => id).sort().join()

/**
 * What to change so that an issue is as the draft says. An issue that is sent again may have been created the first
 * time, and is then answered with as it was. Null if it is the same.
 */
export function changesTo(issue: Issue, { title, description = '', statusId, priority, assignee, deadline, project, labels }: IssueDraft): IssuePatch | null {
  const patch: IssuePatch = {
    ...(title !== issue.title && { title }),
    ...(description !== issue.description && { description }),
    ...(statusId !== undefined && statusId !== issue.statusId && { statusId }),
    ...(priority !== undefined && priority !== issue.priority && { priority }),
    ...(!isSame(assignee, issue.assignee) && { assignee: assignee ?? null }),
    ...(deadline !== undefined && deadline !== issue.deadline && { deadline }),
    ...(!isSame(project, issue.project) && { project: project ?? null, confirmPublic: true }),
    ...(idsOf(labels) !== idsOf(issue.labels) && { labels: labels ?? [] }),
  }
  return Object.keys(patch).length > 0 ? patch : null
}
