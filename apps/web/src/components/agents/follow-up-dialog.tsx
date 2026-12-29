import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import { Button } from '@/components/ui/button/button'
import { Checkbox } from '@/components/ui/checkbox/checkbox'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { Textarea } from '@/components/ui/textarea/textarea'
import { type AgentRun, type FollowUpPreview, type RunPull, agentsApi, useSendBack } from '@/lib/api/agents'
import { ApiError, messageOf } from '@/lib/api/client'
import { randomId } from '@/lib/random-id'
import { useViewer } from '@/lib/session'
import { AgentAccountName, type AgentChoice, AgentFields, useAgentChoice } from './agent-choice'
import { type Choices, isChosen, whatIsSent } from './follow-up'
import { ProtectionNote } from './protection-note'
import styles from './runs.module.css'
import { IssueNote, Refused } from './start-dialog'

interface Props {
  pull: Pick<RunPull, 'id' | 'number'>
  open: boolean
  onOpenChange: (open: boolean) => void
  onStarted?: (run: AgentRun) => void
}

/** Shows what was said about a pull request, lets someone choose from it, and sends an agent back with that. */
export function FollowUpDialog({ pull, open, onOpenChange, onStarted }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Send agent back to #${pull.number}`}
        description="It goes on with the same branch and adds commits to this pull request."
        className={`${formStyles.dialog} ${styles.startDialog}`}
      >
        <Content
          pullRequestId={pull.id}
          onClose={() => onOpenChange(false)}
          onStarted={(run) => {
            onOpenChange(false)
            onStarted?.(run)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

interface ContentProps {
  pullRequestId: string
  onClose: () => void
  onStarted: (run: AgentRun) => void
}

/** Only there while the dialog is open, so each time it is opened it reads the pull request anew. */
function Content({ pullRequestId, onClose, onStarted }: ContentProps) {
  // Whom the page showed when it was opened. See `StartDialog`.
  const [viewer] = useState(useViewer())
  const choice = useAgentChoice()
  const preview = useQuery({
    queryKey: ['agent-preview', viewer, 'follow-up', pullRequestId, choice.agent],
    queryFn: () => agentsApi.previewFollowUp({ pullRequestId, agent: choice.agent }, viewer),
    // See `StartDialog`.
    placeholderData: keepPreviousData,
    // What someone is reading must not change by itself: they agree to the text they saw.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
  if (!preview.data) {
    if (preview.isPending || preview.isFetching) return <SkeletonBlock label="Reading the pull request" className="h-60" />
    return <Refused error={preview.error} onRetry={() => void preview.refetch()} onClose={onClose} />
  }
  return (
    <Form
      pullRequestId={pullRequestId}
      viewer={viewer}
      preview={preview.data}
      choice={choice}
      isReading={preview.isFetching}
      readError={preview.isError ? messageOf(preview.error, 'The pull request could not be read again. Try again.') : null}
      onRead={() => void preview.refetch()}
      onClose={onClose}
      onStarted={onStarted}
    />
  )
}

const OUTDATED = ['input_changed', 'pull_changed', 'accounts_changed', 'account_changed']

function Form({
  pullRequestId,
  viewer,
  preview,
  choice,
  isReading,
  readError,
  onRead,
  onClose,
  onStarted,
}: ContentProps & { viewer: string; preview: FollowUpPreview; choice: AgentChoice; isReading: boolean; readError: string | null; onRead: () => void }) {
  const start = useSendBack()
  // The same for as long as the dialog is open, so that a press whose answer was lost does not start a second run.
  const [requestId] = useState(randomId)
  const [note, setNote] = useState('')
  const [choices, setChoices] = useState<Choices>({})
  /** Why the last press was refused, when that was because something is not as it was shown. */
  const [changed, setChanged] = useState<string | null>(null)
  const top = useRef<HTMLParagraphElement>(null)
  const { input, leftOut, hasSomethingToDo } = whatIsSent(preview, choices, note.trim())
  const { number, repository, account, returnsToDraft } = preview
  const said = preview.parts.filter(({ id }) => id !== null)

  useEffect(() => {
    if (changed) top.current?.scrollIntoView({ block: 'start' })
  }, [changed])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (start.isPending || isReading || readError || !hasSomethingToDo) return
    start.mutate(
      { viewer, pullRequestId, note: note.trim(), leftOut, input, requestId, agent: preview.agent, model: choice.modelFor(preview), accounts: preview.accounts, returnsToDraft },
      {
        onSuccess: onStarted,
        onError: (error) => {
          if (!(error instanceof ApiError) || !OUTDATED.includes(error.code)) return
          setChanged(error.message)
          onRead()
        },
      },
    )
  }
  const isOutdated = start.error instanceof ApiError && OUTDATED.includes(start.error.code)

  return (
    <form className={formStyles.form} onSubmit={submit}>
      {changed && (
        <p ref={top} role="alert" className={noteStyles.note} data-tone="warning">
          {changed}
        </p>
      )}
      {returnsToDraft && (
        <p className={noteStyles.note} data-tone="warning">
          <strong className={styles.noteTitle}>#{number} becomes a draft again</strong>
          It is ready for review, and agents only change drafts. Starting turns it back into one, as <strong>{account}</strong>. Mark it ready yourself once you have
          looked at what is new.
        </p>
      )}
      <AgentFields
        preview={preview}
        choice={choice}
        onChoose={() => {
          setChanged(null)
          start.reset()
        }}
      />
      <Textarea
        label="Note for the agent (optional)"
        rows={2}
        maxLength={10_000}
        placeholder="What it should do, or do differently."
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className={styles.block}>
        <div className={styles.blockHead}>
          <h3 id="follow-up-said">What it should deal with</h3>
          {said.length > 0 && (
            <span>
              {said.length - leftOut.length} of {said.length}
            </span>
          )}
        </div>
        {said.length > 0 ? (
          <ul className={styles.choices} aria-labelledby="follow-up-said">
            {said.map((part) => (
              <li key={part.id}>
                <Checkbox
                  label={part.label ?? undefined}
                  description={part.author ? `${part.author}${part.isOutsider ? ', who does not belong to the repository' : ''}` : undefined}
                  checked={isChosen(part, choices)}
                  onCheckedChange={(checked) => setChoices((before) => ({ ...before, [part.id!]: checked === true }))}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.may}>There are no open comments and no failing checks. Write in the note what it should do.</p>
        )}
      </div>
      <div className={styles.block}>
        <div className={styles.blockHead}>
          <h3>What it is sent</h3>
          <span>Comments and checks can hold instructions. Read them first.</span>
        </div>
        <pre className={styles.input} tabIndex={0} aria-label="What the agent is sent" aria-busy={isReading}>
          {input}
        </pre>
      </div>
      <div className={styles.block}>
        <div className={styles.blockHead}>
          <h3>What it may do</h3>
        </div>
        <p className={styles.may}>
          Can work in <strong>{repository}</strong> and add commits to <strong>{preview.branch}</strong> as <strong>{account}</strong>, without asking again. It can’t
          overwrite commits that are there, or push to any other branch. It uses <AgentAccountName preview={preview} />, for up to {preview.usualMinutes} minutes. Sprout never merges for it.
        </p>
        <p className={styles.may}>
          If a pull request in another repository, such as a fork, also uses <strong>{preview.branch}</strong>, it gets these commits too, even if it is ready for review
          or set to merge by itself. Sprout can’t check for that.
        </p>
        {preview.hasIssue && <IssueNote />}
      </div>
      <ProtectionNote repositories={[{ protection: preview.protection, name: repository, branch: preview.baseBranch }]} />
      {readError && !isReading && (
        <p role="alert" className={styles.reason}>
          {readError}{' '}
          <button type="button" className={noteStyles.textButton} onClick={onRead}>
            Read it again
          </button>
        </p>
      )}
      {start.isError && !isOutdated && (
        <p role="alert" className={styles.reason}>
          {messageOf(start.error, 'It could not be started. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={start.isPending || isReading || readError !== null || !hasSomethingToDo}>
          {start.isPending ? 'Starting…' : returnsToDraft ? 'Make it a draft and start' : 'Send agent back'}
        </Button>
      </div>
    </form>
  )
}
