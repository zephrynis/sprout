import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { ApiError } from '@/lib/api/client'
import {
  type Action,
  type ActionKind,
  type ActingAccount,
  type PullRequest,
  abilitiesQuery,
  conversationQuery,
  deniedQuery,
  filesQuery,
  refreshPullRequest,
  useAct,
  useChooseAccount,
} from '@/lib/api/pull-requests'

export interface PullNotice {
  tone: 'error' | 'info'
  text: string
}

/**
 * The account someone was shown first. It stays the same even if another one is chosen meanwhile, in
 * another tab for example: then `changedTo` is that one, and nothing may be sent until they `accept` it.
 */
export function useShownAccount(current: ActingAccount | null | undefined) {
  const [shown, accept] = useState<ActingAccount | null>(null)
  if (!shown && current) accept(current)
  const account = shown ?? current ?? null
  const changedTo = account && current && current.connectionId !== account.connectionId ? current : null
  return { account, changedTo, accept }
}

/**
 * What the open page knows and can do. Everything that depends on the code uses `seenSha`, the
 * commit this person has in front of them. It only moves when they ask to see newer commits, so
 * nothing can be approved or merged that arrived behind their back.
 *
 * The account is held still in the same way, for everything on the page: whatever is open or half
 * written when it changes elsewhere waits until they have agreed to go on as the other one.
 *
 * Nothing can be sent either while the conversation is the last copy, until the host has said what is
 * there now. The same goes for one the host has refused to show, until it does so again.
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
  const conversation = useQuery(conversationQuery(pull.id))
  const talk = conversation.data
  const isCopy = talk !== undefined && talk.asOf !== null
  const { data: isDenied } = useQuery(deniedQuery(pull.id))
  const denied = isDenied ? { isFetching: conversation.isFetching, retry: () => void conversation.refetch() } : null
  const copy =
    talk && (isCopy || conversation.isError)
      ? {
          asOf: talk.asOf ?? new Date(conversation.dataUpdatedAt).toISOString(),
          /** Why it could not be read again, or null while that is still going on. */
          error: conversation.error,
          /** Whether nothing can be sent because of it. */
          isHolding: isCopy,
          isFetching: conversation.isFetching,
          retry: () => void conversation.refetch(),
        }
      : null
  const abilities = acting.data?.abilities ?? null
  const choose = useChooseAccount(pull.id)
  const { account, changedTo, accept } = useShownAccount(acting.data?.account)
  /** Not while they are choosing here themselves. */
  const accountChangedTo = choose.isPending ? null : changedTo
  const hasNewCommits = pull.headSha !== seenSha || (abilities !== null && abilities.headSha !== seenSha)

  const showNewest = useCallback(() => {
    setSeenSha(pull.headSha)
    setNotice(null)
    void refreshPullRequest(queryClient, pull.id)
  }, [queryClient, pull.id, pull.headSha])

  const acceptAccount = (next: ActingAccount) => {
    accept(next)
    setNotice(null)
  }
  /** Theirs to change here, which is as good as agreeing to it. */
  const chooseAccount = (next: ActingAccount) => choose.mutate(next.connectionId, { onSuccess: () => acceptAccount(next) })
  const isHeld = choose.isPending || accountChangedTo !== null

  /**
   * Resolves to whether it was done, so that what was typed is only cleared then. It always goes out as
   * the account on the page: callers cannot name another, and Sprout refuses if it is no longer in use.
   */
  const run = useCallback(
    async (action: Action): Promise<boolean> => {
      // The page says why, and what to do about it.
      if (isHeld) return false
      if (isDenied) {
        setNotice({ tone: 'error', text: 'Nothing was sent, because Sprout may not read this pull request at the moment.' })
        return false
      }
      if (isCopy) {
        setNotice({ tone: 'error', text: 'Nothing was sent, because what you see is not up to date yet. Try again once it is.' })
        return false
      }
      setNotice(null)
      if (!account) {
        setNotice({ tone: 'error', text: `Sprout does not know yet which ${pull.integration.name} account you act with. Try again in a moment.` })
        return false
      }
      try {
        const { result, message } = await act.mutateAsync({ action, headSha: seenSha, connectionId: account.connectionId })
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
    [act, seenSha, account, isHeld, isCopy, isDenied, pull.integration.name],
  )

  return {
    acting: acting.data ?? null,
    /** Whose name everything done here will carry. */
    account,
    /** Set when another account was chosen elsewhere. Nothing is sent until it is accepted. */
    accountChangedTo,
    acceptAccount,
    chooseAccount,
    abilities,
    /** What to offer: undefined when it should not be shown at all. */
    can: (kind: ActionKind) => abilities?.can[kind],
    isElsewhere: (kind: ActionKind) => abilities?.elsewhere.includes(kind) ?? false,
    run,
    /** Nothing can be sent right now. */
    isBusy: act.isPending || isHeld || isCopy || isDenied,
    /** Set while the page shows something the host has not confirmed. */
    copy,
    /** Set from when the host refused to show it until it does so again. */
    denied,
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
