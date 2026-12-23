import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { ApiError } from '@/lib/api/client'
import { type Action, type ActionKind, type ActingAccount, type PullRequest, abilitiesQuery, filesQuery, refreshPullRequest, useAct } from '@/lib/api/pull-requests'

export interface PullNotice {
  tone: 'error' | 'info'
  text: string
}

/**
 * The account a dialog showed when it opened. It stays the same until the dialog closes, even if
 * another one is chosen meanwhile, in another tab for example: then `changedTo` is that one, and
 * nothing may be sent until the person has seen it.
 */
export function useShownAccount(current: ActingAccount | null | undefined, isOpen = true) {
  const [shown, setShown] = useState<ActingAccount | null>(null)
  if (isOpen && !shown && current) setShown(current)
  if (!isOpen && shown) setShown(null)
  const account = isOpen ? (shown ?? current ?? null) : null
  const changedTo = account && current && current.connectionId !== account.connectionId ? current : null
  return { account, changedTo }
}

/**
 * What the open page knows and can do. Everything that depends on the code uses `seenSha`, the
 * commit this person has in front of them. It only moves when they ask to see newer commits, so
 * nothing can be approved or merged that arrived behind their back.
 */
export function usePull(pull: PullRequest) {
  const queryClient = useQueryClient()
  const acting = useQuery(abilitiesQuery(pull.id))
  const act = useAct(pull.id)
  const [seenSha, setSeenSha] = useState(() => {
    // Changes kept from an earlier visit may be about an older commit.
    const kept = queryClient.getQueryData(filesQuery(pull.id).queryKey)
    if (kept && kept.headSha !== pull.headSha) queryClient.removeQueries({ queryKey: filesQuery(pull.id).queryKey })
    return pull.headSha
  })
  const [notice, setNotice] = useState<PullNotice | null>(null)
  const abilities = acting.data?.abilities ?? null
  const current = acting.data?.account ?? null
  const hasNewCommits = pull.headSha !== seenSha || (abilities !== null && abilities.headSha !== seenSha)

  const showNewest = useCallback(() => {
    setSeenSha(pull.headSha)
    setNotice(null)
    void refreshPullRequest(queryClient, pull.id)
  }, [queryClient, pull.id, pull.headSha])

  /**
   * Resolves to whether it was done, so that what was typed is only cleared then. It goes out as the
   * account on the page, or the one a dialog showed, and is refused if that is no longer the one in use.
   */
  const run = useCallback(
    async (action: Action, as: ActingAccount | null = current): Promise<boolean> => {
      setNotice(null)
      if (!as) {
        setNotice({ tone: 'error', text: `Sprout does not know yet which ${pull.integration.name} account you act with. Try again in a moment.` })
        return false
      }
      try {
        const { result, message } = await act.mutateAsync({ action, headSha: seenSha, connectionId: as.connectionId })
        const worked = result === 'done' || result === 'partial' || result === 'pending'
        const text = message ?? (result === 'pending' ? `${pull.integration.name} is still working on it. This page shows when it is done.` : null)
        if (text) setNotice({ tone: result === 'done' || result === 'pending' ? 'info' : 'error', text })
        return worked
      } catch (error) {
        // Sprout's own words, whichever kind of error: the API never passes on what a host said.
        const text = error instanceof ApiError ? error.message : 'Sprout could not be reached. Check your connection, then try again.'
        setNotice({ tone: 'error', text })
        return false
      }
    },
    [act, seenSha, current, pull.integration.name],
  )

  return {
    acting: acting.data ?? null,
    abilities,
    /** What to offer: undefined when it should not be shown at all. */
    can: (kind: ActionKind) => abilities?.can[kind],
    isElsewhere: (kind: ActionKind) => abilities?.elsewhere.includes(kind) ?? false,
    run,
    isBusy: act.isPending,
    busyWith: act.isPending ? act.variables?.action.kind : undefined,
    seenSha,
    setSeenSha,
    hasNewCommits,
    showNewest,
    notice,
    setNotice,
  }
}
export type PullActions = ReturnType<typeof usePull>
