import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { LinkProps } from '@tanstack/react-router'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { Textarea } from '@/components/ui/textarea/textarea'
import { useDefaultStatus } from '@/hooks/use-default-status'
import { type AgentRun, type IssueAgents, type RunPreview, agentsApi, useStartRun } from '@/lib/api/agents'
import { ApiError, messageOf } from '@/lib/api/client'
import { randomId } from '@/lib/random-id'
import { useSession, useViewer } from '@/lib/session'
import { AgentAccountName, type AgentChoice, AgentFields, useAgentChoice } from './agent-choice'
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
  const [hasAny] = useState(current.length > 0)
  const choice = useAgentChoice()
  const preview = useQuery({
    queryKey: ['agent-preview', viewer, issueKey, choice.agent],
    queryFn: () => agentsApi.preview({ issueKey, agent: choice.agent }, viewer),
    enabled: hasAny,
    // What is typed stays while it is read for another agent. It cannot be started until then.
    placeholderData: keepPreviousData,
    // What someone is reading must not change by itself: they agree to the text they saw.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })

  if (!hasAny) {
    const settings = isOwner ? { to: '/settings/agents' as const, label: 'Open agent settings' } : undefined
    return (
      <Blocked title="No repository for agents" action={settings} onClose={onClose}>
        This workspace shows none that agents may use. {isOwner ? 'Look at them in the workspace’s agent settings.' : 'Ask a workspace owner.'}
      </Blocked>
    )
  }
  if (preview.data) {
    return (
      <Form
        issueKey={issueKey}
        viewer={viewer}
        preview={preview.data}
        choice={choice}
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
        title={code === 'expires_soon' ? 'Your sign-in ends soon' : 'Your agent account is needed'}
        action={{ to: '/account/agents', label: 'Agent accounts' }}
        onClose={onClose}
      >
        {code === 'not_signed_in' && 'Agents work with your own account. '}
        {error.message}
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
  const todo = useDefaultStatus('todo')
  const inProgress = useDefaultStatus('in_progress')
  return (
    <p className={styles.may}>
      It can read new comments and move the issue between {todo} and {inProgress}. Everyone in the
      workspace can read comments. The agent can post only after opening a repository, and only if every repository offered or opened in this run
      and any run it follows is known to be public.
    </p>
  )
}

/** `account_changed` is the same as `accounts_changed`, noticed a moment later. */
const ACCOUNTS_CHANGED = ['accounts_changed', 'account_changed']
const OUTDATED = ['input_changed', 'reviews_changed', ...ACCOUNTS_CHANGED]
const isOutdated = (error: unknown): error is ApiError => error instanceof ApiError && OUTDATED.includes(error.code)

const ISSUE_CHANGED = 'The issue has changed'

/** The API names one reason, but by the time it is read again more can be different. */
function whatChanged({ preview: before, code }: { preview: RunPreview; code: string }, now: RunPreview) {
  const isIssue = code === 'input_changed' || before.input !== now.input
  const isAccounts =
    ACCOUNTS_CHANGED.includes(code) || before.accounts.agent !== now.accounts.agent || before.accounts.connectionId !== now.accounts.connectionId
  if (code === 'reviews_changed' || before.reviewsDrafts !== now.reviewsDrafts) {
    return isIssue || isAccounts ? 'Several things have changed' : 'Whether another agent reviews its drafts has changed'
  }
  if (isIssue && isAccounts) return 'The issue and the accounts this uses have changed'
  return isAccounts ? 'The accounts this uses have changed' : ISSUE_CHANGED
}

const names = new Intl.ListFormat('en', { type: 'conjunction' })

/** That its drafts are reviewed, which uses the same accounts once more. Starting agrees to it. */
function ReviewNote({ preview }: { preview: RunPreview }) {
  const { account, reviewsDrafts, usualMinutes } = preview
  if (!reviewsDrafts) return null
  return (
    <>
      {' '}
      When it has finished, <strong>another agent reviews each draft</strong>. That also uses <AgentAccountName preview={preview} />, with the same model, for up to {usualMinutes} minutes each, and comments as{' '}
      <strong>{account}</strong>.
    </>
  )
}

/** It opens the ones it needs by itself, so this is about all of them. */
function MayUseSeveral({ preview }: { preview: RunPreview }) {
  const { repositories, account, usualMinutes, keepsPrivateApart } = preview
  const publishable = repositories.filter(({ canPublish }) => canPublish)
  const where = publishable.length === repositories.length ? 'them' : publishable.length === 1 ? publishable[0].name : `${publishable.length} of them`
  return (
    <p className={styles.may}>
      Can open any of <strong>{repositories.length} repositories</strong> when it needs one
      {publishable.length > 0 ? (
        <>
          , push to its own branches and open draft pull requests in <strong>{where}</strong> as <strong>{account}</strong>, without asking again.
        </>
      ) : (
        <>
          {' '}
          and work in a copy, as <strong>{account}</strong>.
        </>
      )}{' '}
      It uses <AgentAccountName preview={preview} />, for up to {usualMinutes} minutes.{' '}
      {publishable.length > 0 ? (
        <>
          Sprout never merges for it.
          <ReviewNote preview={preview} />
          {repositories.some(({ isPrivate }) => isPrivate) && keepsPrivateApart && ' Once it has opened a private one, it can’t push to public ones any more.'}
        </>
      ) : (
        <>
          <strong>It can’t push or open pull requests in any of them</strong>, only in public repositories on github.com that you can change. You can read what it did
          in its log, but the changes themselves are deleted.
        </>
      )}
    </p>
  )
}

const LEFT_OUT = {
  other_account: 'you use another account there',
  no_access: 'your account can’t read it',
  empty: 'has no branch yet',
}

function RepositoryList({ preview: { repositories, leftOut } }: { preview: RunPreview }) {
  return (
    <details className={styles.fold}>
      <summary>
        <Icon icon={ArrowRight01Icon} size={14} className={styles.chevron} />
        <span className={styles.foldText}>
          {repositories.length === 1 ? 'The repository' : `All ${repositories.length} repositories`}
          {leftOut.length > 0 && `, and ${leftOut.length} it can’t use`}
        </span>
      </summary>
      <ul className={styles.files} tabIndex={0} aria-label="Repositories">
        {repositories.map(({ id, name, isPrivate, canWrite, canPublish }) => (
          <li key={id}>
            {name} · {isPrivate ? 'private' : 'public'}
            {!canWrite ? ' · read only' : canPublish ? '' : ' · no pushes'}
          </li>
        ))}
        {leftOut.map(({ name, why }) => (
          <li key={`left-out-${name}`}>
            {name} · not used, {LEFT_OUT[why]}
          </li>
        ))}
      </ul>
    </details>
  )
}

function Form({
  issueKey,
  viewer,
  preview,
  choice,
  isReading,
  readError,
  onRead,
  onClose,
  onStarted,
}: {
  issueKey: string
  viewer: string
  preview: RunPreview
  choice: AgentChoice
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
      { viewer, issueKey, note: trimmed, input: text, requestId, agent: preview.agent, model: choice.modelFor(preview), accounts: preview.accounts, reviewsDrafts: preview.reviewsDrafts },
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
  const only = preview.repositories.length === 1 ? preview.repositories[0] : null
  const protection = <ProtectionNote repositories={preview.repositories} />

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
                It would now use <strong>{preview.account}</strong> and <AgentAccountName preview={preview} />.{' '}
              </>
            )}
            {changed === ISSUE_CHANGED ? 'Look at what will be sent again' : 'Look at everything below again'}, then start it.
          </p>
          {protection}
        </div>
      )}
      <AgentFields
        preview={preview}
        choice={choice}
        onChoose={() => {
          // Whatever was refused was about the other one.
          setRefused(null)
          start.reset()
        }}
      />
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
        {!only ? (
          <MayUseSeveral preview={preview} />
        ) : only.canPublish ? (
          <p className={styles.may}>
            Can work in <strong>{only.name}</strong>, push to its own branches and open draft pull requests as{' '}
            <strong>{preview.account}</strong>, without asking again. It uses <AgentAccountName preview={preview} />, for up to {preview.usualMinutes} minutes. Sprout never merges for it.
            <ReviewNote preview={preview} />
          </p>
        ) : (
          <p className={styles.may}>
            Can work in a copy of <strong>{only.name}</strong>, which you can change as <strong>{preview.account}</strong>. It uses <AgentAccountName preview={preview} />, for up to{' '}
            {preview.usualMinutes} minutes.{' '}
            <strong>It can’t push or open pull requests here</strong>, so you can read what it did in its log, but the changes themselves are deleted. {only.publishProblem}
          </p>
        )}
        <IssueNote />
        {(!only || preview.leftOut.length > 0) && <RepositoryList preview={preview} />}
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
