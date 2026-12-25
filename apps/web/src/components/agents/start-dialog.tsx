import { useQuery } from '@tanstack/react-query'
import type { LinkProps } from '@tanstack/react-router'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { Textarea } from '@/components/ui/textarea/textarea'
import { type AgentRun, type IssueAgents, type RunPreview, agentsApi, useStartRun } from '@/lib/api/agents'
import { ApiError } from '@/lib/api/client'
import { randomId } from '@/lib/random-id'
import { useSession, useViewer } from '@/lib/session'
import { ProtectionNote } from './protection-note'
import styles from './runs.module.css'

interface Props {
  issueKey: string
  repositories: IssueAgents['repositories']
  open: boolean
  onOpenChange: (open: boolean) => void
  onStarted?: (run: AgentRun) => void
}

/** Shows exactly what an agent would be sent and may do, and starts it. */
export function StartDialog({ issueKey, repositories, open, onOpenChange, onStarted }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Start work on ${issueKey}`}
        description="An agent works on it on the server. You can close this page meanwhile."
        className={`${formStyles.dialog} ${styles.startDialog}`}
      >
        <Content
          issueKey={issueKey}
          repositories={repositories}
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

interface ContentProps extends Pick<Props, 'issueKey' | 'repositories'> {
  onClose: () => void
  onStarted: (run: AgentRun) => void
}

/** Only there while the dialog is open, so each time it is opened it reads the issue anew. */
function Content({ issueKey, repositories: current, onClose, onStarted }: ContentProps) {
  const isOwner = useSession()?.role === 'owner'
  // Those of the moment it was opened. The page behind it goes on reading, and nothing here may follow that.
  const [viewer] = useState(useViewer())
  const [repositories] = useState(current)
  const repositoryId = repositories.length === 1 ? repositories[0].id : null
  const preview = useQuery({
    queryKey: ['agent-preview', viewer, issueKey, repositoryId],
    queryFn: () => agentsApi.preview({ issueKey, repositoryId: repositoryId! }, viewer),
    enabled: repositoryId !== null,
    // What someone is reading must not change by itself: they agree to the text they saw.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })

  if (repositoryId === null) {
    const settings = isOwner ? { to: '/settings/agents' as const, label: 'Open agent settings' } : undefined
    return repositories.length === 0 ? (
      <Blocked title="No repository for agents" action={settings} onClose={onClose}>
        This workspace shows none that agents may use. {isOwner ? 'Look at them in the workspace’s agent settings.' : 'Ask a workspace owner.'}
      </Blocked>
    ) : (
      <Blocked title="Agents can only use one repository for now" action={settings} onClose={onClose}>
        This workspace shows {repositories.length} repositories that agents may use.{' '}
        {isOwner ? 'Keep them out of all but one in the workspace’s agent settings.' : 'Ask a workspace owner to keep them out of all but one.'}
      </Blocked>
    )
  }
  if (preview.data) {
    return (
      <Form
        issueKey={issueKey}
        repositoryId={repositoryId}
        viewer={viewer}
        preview={preview.data}
        isReading={preview.isFetching}
        readError={preview.isError ? messageOf(preview.error, 'The issue could not be read again. Try again.') : null}
        onRead={() => void preview.refetch()}
        onClose={onClose}
        onStarted={onStarted}
      />
    )
  }
  if (preview.isPending || preview.isFetching) return <SkeletonBlock label="Reading the issue" className="h-60" />
  return <Refused error={preview.error} onRetry={() => void preview.refetch()} onClose={onClose} />
}

const SIGN_IN = ['not_signed_in', 'expires_soon']
const ACCOUNT = ['no_account', 'identity_only', 'expired']

/** What is missing, and where to get it. */
export function Refused({ error, onRetry, onClose }: { error: Error; onRetry: () => void; onClose: () => void }) {
  const code = error instanceof ApiError ? error.code : ''
  if (SIGN_IN.includes(code)) {
    return (
      <Blocked
        title={code === 'expires_soon' ? 'Your sign-in to Claude Code ends soon' : 'Claude Code is not connected'}
        action={{ to: '/account/agents', label: 'Connect Claude Code' }}
        onClose={onClose}
      >
        {code === 'expires_soon' ? error.message : 'Agents work with your own Claude account. Connect it once, then start from here.'}
      </Blocked>
    )
  }
  if (ACCOUNT.includes(code)) {
    return (
      <Blocked title="Your code host account is needed" action={{ to: '/account/connected-accounts', label: 'Connected accounts' }} onClose={onClose}>
        {error.message}
      </Blocked>
    )
  }
  return (
    <Blocked title="An agent can’t start here now" onRetry={onRetry} onClose={onClose}>
      {messageOf(error, 'What it would be sent could not be read. Try again.')}
    </Blocked>
  )
}

export function Blocked({
  title,
  children,
  action,
  onRetry,
  onClose,
}: {
  title: string
  children: ReactNode
  action?: { to: LinkProps['to']; label: string }
  onRetry?: () => void
  onClose: () => void
}) {
  return (
    <div className={formStyles.form}>
      <div className={noteStyles.note} role="status">
        <strong className={styles.noteTitle}>{title}</strong>
        {children}
      </div>
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        {onRetry && (
          <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )}
        {action && (
          <ButtonLink to={action.to} data-primary="" className={styles.footerLink}>
            {action.label}
          </ButtonLink>
        )}
      </div>
    </div>
  )
}

/** What an agent may do with its issue. Also for one that is sent back to a pull request. */
export function IssueNote() {
  return (
    <p className={styles.may}>
      It can read new comments and move the issue between Todo and In progress. Only runs that have used public repositories exclusively can post comments as an agent
      working for you, because everyone in the workspace can read them.
    </p>
  )
}

/** `account_changed` is the same as `accounts_changed`, noticed a moment later. */
const OUTDATED = ['input_changed', 'accounts_changed', 'account_changed']
const isOutdated = (error: unknown): error is ApiError => error instanceof ApiError && OUTDATED.includes(error.code)

const ISSUE_CHANGED = 'The issue has changed'

/** The API names one reason, but by the time it is read again more can be different. */
function whatChanged({ preview: before, code }: { preview: RunPreview; code: string }, now: RunPreview) {
  const isIssue = code === 'input_changed' || before.input !== now.input
  const isAccounts =
    code !== 'input_changed' || before.accounts.claude !== now.accounts.claude || before.accounts.connectionId !== now.accounts.connectionId
  if (isIssue && isAccounts) return 'The issue and the accounts this uses have changed'
  return isAccounts ? 'The accounts this uses have changed' : ISSUE_CHANGED
}

const names = new Intl.ListFormat('en', { type: 'conjunction' })

function Form({
  issueKey,
  repositoryId,
  viewer,
  preview,
  isReading,
  readError,
  onRead,
  onClose,
  onStarted,
}: {
  issueKey: string
  repositoryId: string
  viewer: string
  preview: RunPreview
  isReading: boolean
  readError: string | null
  onRead: () => void
  onClose: () => void
  onStarted: (run: AgentRun) => void
}) {
  const start = useStartRun()
  // The same for as long as the dialog is open, so that a press whose answer was lost does not start a second run.
  const [requestId] = useState(randomId)
  const [note, setNote] = useState('')
  /** What was on the screen when the last press was refused, because that is no longer how it is. */
  const [refused, setRefused] = useState<{ preview: RunPreview; code: string } | null>(null)
  const hasChanged = refused !== null
  const changed = refused && whatChanged(refused, preview)
  const top = useRef<HTMLDivElement>(null)
  const sent = useRef<HTMLPreElement>(null)
  const trimmed = note.trim()
  const text = trimmed ? preview.input + preview.beforeNote + trimmed : preview.input

  // What is new is at the end: a comment that was added, or the note.
  useEffect(() => {
    if (hasChanged || trimmed) sent.current?.scrollTo({ top: sent.current.scrollHeight })
  }, [hasChanged, trimmed, text])
  useEffect(() => {
    if (hasChanged) top.current?.scrollIntoView({ block: 'start' })
  }, [hasChanged, changed])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (start.isPending || isReading || readError) return
    start.mutate(
      { viewer, issueKey, repositoryId, note: trimmed, input: text, requestId, accounts: preview.accounts },
      {
        onSuccess: onStarted,
        onError: (error) => {
          if (!isOutdated(error)) return
          setRefused({ preview, code: error.code })
          onRead()
        },
      },
    )
  }
  const isChange = isOutdated(start.error)
  const claude = (
    <>
      your Claude account{preview.claudeKind && <> (<strong>{preview.claudeKind}</strong>)</>}
    </>
  )
  const protection = <ProtectionNote protection={preview.protection} repository={preview.repository} branch={preview.branch} />

  return (
    <form className={formStyles.form} onSubmit={submit}>
      {hasChanged && (
        // The warning about the branch comes along, so that neither has to be scrolled to.
        <div ref={top} className={styles.notes}>
          <p role="alert" className={noteStyles.note} data-tone="warning">
            {changed} since you opened this.{' '}
            {changed !== ISSUE_CHANGED && !isReading && !readError && (
              // Here too, because on a phone the text about it is further down than the button.
              <>
                It would now use <strong>{preview.account}</strong> and {claude}.{' '}
              </>
            )}
            {changed === ISSUE_CHANGED ? 'Look at what will be sent again' : 'Look at everything below again'}, then start it.
          </p>
          {protection}
        </div>
      )}
      <Textarea
        label="Note for the agent (optional)"
        rows={2}
        maxLength={10_000}
        placeholder="Anything it should know that is not in the issue."
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className={styles.block}>
        <div className={styles.blockHead}>
          <h3>What it is sent</h3>
          <span>Written by {names.format(preview.authors)}</span>
        </div>
        <pre ref={sent} className={styles.input} tabIndex={0} aria-label="What the agent is sent" aria-busy={isReading}>
          {text}
        </pre>
      </div>
      <div className={styles.block}>
        <div className={styles.blockHead}>
          <h3>What it may do</h3>
        </div>
        {preview.canPublish ? (
          <p className={styles.may}>
            Can work in <strong>{preview.repository}</strong>, push to its own branches and open draft pull requests as{' '}
            <strong>{preview.account}</strong>, without asking again. It uses {claude}, for up to {preview.usualMinutes} minutes. Sprout never merges for it.
          </p>
        ) : (
          <p className={styles.may}>
            Can work in a copy of <strong>{preview.repository}</strong>, which you can change as <strong>{preview.account}</strong>. It uses {claude}, for up to{' '}
            {preview.usualMinutes} minutes.{' '}
            <strong>It can’t push or open pull requests here</strong>, so you can read what it did in its log, but the changes themselves are deleted. {preview.publishProblem}
          </p>
        )}
        <IssueNote />
      </div>
      {!hasChanged && protection}
      {readError && (
        <p role="alert" className={styles.reason}>
          {readError}{' '}
          <button type="button" className={noteStyles.textButton} onClick={onRead}>
            Read it again
          </button>
        </p>
      )}
      {start.isError && !isChange && (
        <p role="alert" className={styles.reason}>
          {messageOf(start.error, 'It could not be started. Try again.')}
        </p>
      )}
      <div className={formStyles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" data-primary="" disabled={start.isPending || isReading || readError !== null}>
          {start.isPending ? 'Starting…' : 'Start work'}
        </Button>
      </div>
    </form>
  )
}
