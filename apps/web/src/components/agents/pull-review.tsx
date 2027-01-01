import { BotIcon } from '@hugeicons/core-free-icons'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import pullStyles from '@/components/pull-requests/pull-properties.module.css'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Icon, StopGlyph } from '@/components/ui/lib/icons'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type AgentRun, type ReviewPreview, type RunReview, agentsApi, isActive, useStartReview } from '@/lib/api/agents'
import { ApiError, messageOf } from '@/lib/api/client'
import { type PullRequest, refreshPullRequest } from '@/lib/api/pull-requests'
import { randomId } from '@/lib/random-id'
import { useViewer } from '@/lib/session'
import { AgentAccountName, type AgentChoice, AgentFields, useAgentChoice } from './agent-choice'
import styles from './runs.module.css'
import { AGENT_VERDICT, stateOf } from './runs'
import { Refused } from './start-dialog'
import { StopDialog, useStopQuestion } from './stop-dialog'

/** The latest review by an agent, beside those by people. */
export function AgentReviewer({ run, review, pull }: { run: AgentRun; review: RunReview; pull: PullRequest }) {
  const queryClient = useQueryClient()
  const stopping = useStopQuestion(run)
  const active = isActive(run)
  // Its comments have just arrived, and nothing else on the page would notice.
  const wasActive = useRef(active)
  useEffect(() => {
    if (wasActive.current && !active) void refreshPullRequest(queryClient, pull.id, { files: false })
    wasActive.current = active
  }, [active, queryClient, pull.id])
  // What the page shows may be newer than what was known when the review was read.
  const isOutdated = review.commit !== null && review.commit !== pull.headSha
  return (
    <li className={pullStyles.item}>
      <span className={`${pullStyles.avatar} ${styles.agentMark}`} aria-hidden="true">
        <Icon icon={BotIcon} size={14} />
      </span>
      <Link to="/runs/$runId" params={{ runId: run.id }} className={pullStyles.text}>
        {run.starter ? `${run.starter.name}’s agent` : 'An agent'}
      </Link>
      <span className={pullStyles.state} title={review.verdict && isOutdated ? `${AGENT_VERDICT[review.verdict]}, but something was pushed since` : undefined}>
        {!review.verdict ? stateOf(run).label : isOutdated ? 'Out of date' : AGENT_VERDICT[review.verdict]}
      </span>
      {active && run.canManage && (
        <button type="button" className={pullStyles.small} aria-label="Stop the review" title="Stop" disabled={run.isStopping} onClick={stopping.ask}>
          <Icon icon={StopGlyph} size={14} />
        </button>
      )}
      <StopDialog {...stopping.dialog} />
    </li>
  )
}

export function AskAgent({ pull, isAgain }: { pull: PullRequest; isAgain: boolean }) {
  const [isAsking, setIsAsking] = useState(false)
  return (
    <>
      <button type="button" className={pullStyles.textButton} onClick={() => setIsAsking(true)}>
        <Icon icon={BotIcon} size={14} />
        {isAgain ? 'Ask an agent to review again' : 'Ask an agent to review'}
      </button>
      <Dialog open={isAsking} onOpenChange={setIsAsking}>
        <DialogContent
          title={`Ask an agent to review #${pull.number}`}
          description="It reads the changes and the code around them on the server. You can close this page meanwhile."
          className={formStyles.dialog}
        >
          <Content pull={pull} onClose={() => setIsAsking(false)} />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Only there while the dialog is open, so each time it is opened it asks anew whose accounts it would use. */
function Content({ pull, onClose }: { pull: PullRequest; onClose: () => void }) {
  const [viewer] = useState(useViewer())
  const choice = useAgentChoice()
  const preview = useQuery({
    queryKey: ['agent-preview', viewer, 'review', pull.id, choice.agent],
    queryFn: () => agentsApi.previewReview({ pullRequestId: pull.id, agent: choice.agent }, viewer),
    // See `StartDialog`.
    placeholderData: keepPreviousData,
    // What someone agrees to must not change by itself.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
  const isOther = preview.isPlaceholderData
  if (preview.isFetching && !isOther) return <SkeletonBlock label="Checking your accounts" className="h-40" />
  if (!preview.data || preview.isError) return <Refused error={preview.error!} onRetry={() => void preview.refetch()} onClose={onClose} />
  return <Form pull={pull} viewer={viewer} preview={preview.data} choice={choice} isReading={isOther} onRead={() => void preview.refetch()} onClose={onClose} />
}

interface FormProps {
  pull: PullRequest
  viewer: string
  preview: ReviewPreview
  choice: AgentChoice
  /** For another agent. Until that is done, `preview` is about the one before. */
  isReading: boolean
  onRead: () => void
  onClose: () => void
}

function Form({ pull, viewer, preview, choice, isReading, onRead, onClose }: FormProps) {
  const start = useStartReview()
  // The same for as long as this is shown, so that a press whose answer was lost does not start a second one.
  const [requestId] = useState(randomId)
  const isChanged = start.error instanceof ApiError && ['accounts_changed', 'account_changed'].includes(start.error.code)
  const isRequested = pull.reviewers.some(({ name, state }) => state === 'pending' && name === preview.account)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (start.isPending || isChanged || isReading) return
    start.mutate({ viewer, pullRequestId: pull.id, requestId, agent: preview.agent, model: choice.modelFor(preview), accounts: preview.accounts }, { onSuccess: onClose })
  }
  return (
    <form className={formStyles.form} onSubmit={submit}>
      <AgentFields preview={preview} choice={choice} onChoose={() => start.reset()} />
      <p className={styles.may}>
        Posts what it finds as <strong>{preview.account}</strong>, marked as written by an agent. It only comments: it never approves, blocks or merges, and it can’t change the
        code or run it.
      </p>
      <p className={styles.may}>
        It uses <AgentAccountName preview={preview} />, for up to {preview.usualMinutes} minutes. A later push makes the review out of date.
      </p>
      {isRequested && (
        <p className={noteStyles.note} data-tone="warning">
          You were asked for a review yourself. {pull.integration.name} counts any review from your account, so it will no longer show yours as waiting.
        </p>
      )}
      {start.isError && (
        <p role="alert" className={styles.reason}>
          {messageOf(start.error, 'It could not be started. Try again.')}{' '}
          {isChanged && (
            <button type="button" className={noteStyles.textButton} onClick={onRead}>
              Look again
            </button>
          )}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={start.isPending || isChanged || isReading}>
          {start.isPending ? 'Starting…' : 'Ask for review'}
        </Button>
      </div>
    </form>
  )
}
