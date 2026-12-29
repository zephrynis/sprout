import { BotIcon, ComputerTerminal01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import styles from '@/components/connections/connections.module.css'
import { Notice } from '@/components/connections/notice'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, SettingsPlaceholder, row } from '@/components/settings/settings-layout'
import { Badge } from '@/components/ui/badge/badge'
import { ButtonAnchor } from '@/components/ui/button-link'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { Icon } from '@/components/ui/lib/icons'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type AgentAccount, type AgentName, type AgentSignIn, type AgentSignInMethod, messageOf } from '@/lib/api/client'
import {
  agentAccountsQuery,
  useCancelAgentSignIn,
  useDisconnectAgent,
  useDismissAgentSignIn,
  useEnterAgentCode,
  useStartAgentSignIn,
} from '@/lib/api/queries'
import { fullDate } from '@/lib/dates'
import { codeState, codeStatus, waitsFor } from './sign-in-code'

/** The accounts a person's agents work with: Claude Code, and Codex where it is installed. */
export function AgentsPage() {
  const accounts = useQuery({
    ...agentAccountsQuery,
    // Shows what the program prints soon after it does.
    refetchInterval: ({ state: { data } }) => ([data?.claude, data?.codex].some((account) => account?.signIn?.state === 'waiting') ? 1500 : false),
  })
  if (accounts.isPending) return <SkeletonBlock label="Loading agents" className="h-14" />
  // An answer that was missed is no reason to take away a sign-in that is under way.
  if (!accounts.data) return <ErrorState title="Agents could not be loaded" onRetry={() => accounts.refetch()} />
  const { claude, codex } = accounts.data
  if (!claude && !codex) {
    return (
      <SettingsPlaceholder
        title="Agents"
        description="The accounts that agents work with for you."
        icon={BotIcon}
        state="Agents are not installed"
        detail="Whoever runs this installation has not set them up."
        link={{ to: '/account/connected-accounts', label: 'Connected accounts' }}
      />
    )
  }
  const shown = { isChecking: accounts.isFetching, onCheck: () => void accounts.refetch() }
  return (
    <>
      {claude && <Program agent="claude" account={claude} {...shown} />}
      {codex && <Program agent="codex" account={codex} {...shown} />}
    </>
  )
}

/** What differs between the programs. The first way to sign in is the usual one. */
const PROGRAMS: Record<
  AgentName,
  { title: string; description: string; plans: string; methods: { method: AgentSignInMethod; label: string }[] }
> = {
  claude: {
    title: 'Claude Code',
    description: 'Agents you start work with your own Claude account. You sign in with Anthropic through Claude Code itself, which runs on this server.',
    plans: 'Use your Claude plan, or pay for API use',
    methods: [
      { method: 'subscription', label: 'Connect Claude Code' },
      { method: 'console', label: 'Use API billing' },
    ],
  },
  codex: {
    title: 'Codex',
    description: 'Agents can also work with your own ChatGPT account. You sign in with OpenAI through Codex itself, which runs on this server.',
    plans: 'Use your ChatGPT plan, or a key of the OpenAI API',
    methods: [
      { method: 'subscription', label: 'Connect Codex' },
      { method: 'api_key', label: 'Use an API key' },
    ],
  },
}

const STATUS = {
  connected: { label: 'Connected', tone: 'success' },
  expired: { label: 'Sign-in ended', tone: 'danger' },
  disconnected: { label: 'Not connected', tone: 'neutral' },
} as const

/** An attempt has ended, and whether it connected anything could not be checked. */
const UNKNOWN = { label: 'Not checked', tone: 'neutral' } as const

function Program({ agent, account, isChecking, onCheck }: { agent: AgentName; account: AgentAccount; isChecking: boolean; onCheck: () => void }) {
  const { title, description, plans, methods } = PROGRAMS[agent]
  const start = useStartAgentSignIn()
  const cancel = useCancelAgentSignIn()
  const dismiss = useDismissAgentSignIn()
  const disconnect = useDisconnectAgent()
  /**
   * The revision at which Disconnect was pressed. It waits for confirmation, which is for that account
   * only: the revision also says whose it is, in case someone else has signed in to Sprout since.
   */
  const [confirming, setConfirming] = useState<string | null>(null)
  const { signIn, revision } = account
  const isConnected = account.status === 'connected'
  const { label, tone } = !isConnected && signIn?.state === 'unknown' ? UNKNOWN : STATUS[account.status]
  const facts = isConnected
    ? [account.kind, account.expiresAt && `sign-in ends ${fullDate(account.expiresAt)}`].filter(Boolean).join(' · ')
    : plans

  const connect = (method: AgentSignInMethod) => {
    disconnect.reset()
    cancel.reset()
    dismiss.reset()
    start.mutate({ agent, method, revision })
  }

  const remove = (shown: string) => {
    start.reset()
    cancel.reset()
    dismiss.reset()
    disconnect.mutate({ agent, revision: shown }, { onSettled: () => setConfirming(null) })
  }

  return (
    <Section
      title={title}
      description={description}
    >
      {disconnect.isSuccess && (
        <Notice tone="success" onClose={() => disconnect.reset()}>
          {title} was disconnected and its sign-in was deleted here.
          {disconnect.data.output && (
            <>
              {' '}
              It said: <span className="wrap-anywhere select-text">{disconnect.data.output}</span>
            </>
          )}
        </Notice>
      )}
      {cancel.isSuccess && isConnected && (
        <Notice tone="success" onClose={() => cancel.reset()}>
          {title} had already signed you in when you cancelled. Disconnect to delete that sign-in.
        </Notice>
      )}
      <ul className="rounded-lg border">
        <li className={row}>
          <span className={styles.mark}>
            <Icon icon={ComputerTerminal01Icon} size={18} />
          </span>
          <div className={styles.info}>
            <div className={styles.title}>
              <p className="truncate font-medium">{title}</p>
              <Badge tone={tone} size="sm" dot pill>
                {label}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{facts}</p>
          </div>
          <div className={styles.actions}>
            {isConnected ? (
              <SettingsButton compact disabled={disconnect.isPending} onClick={() => setConfirming(revision)}>
                Disconnect
              </SettingsButton>
            ) : (
              signIn?.state !== 'waiting' && (
                <>
                  {methods.map(({ method, label: action }, index) => (
                    <SettingsButton
                      key={method}
                      compact
                      {...(index === 0 ? { 'data-primary': true } : {})}
                      disabled={start.isPending}
                      onClick={() => connect(method)}
                    >
                      {start.isPending && start.variables.method === method ? 'Starting…' : action}
                    </SettingsButton>
                  ))}
                </>
              )
            )}
          </div>
        </li>
      </ul>
      {confirming !== null && confirming === revision && (
        <ConfirmDialog
          title={`Disconnect ${title}?`}
          description="Its sign-in is deleted here. Agents can’t work with it for you until you connect it again."
          confirmLabel="Disconnect"
          isPending={disconnect.isPending}
          onConfirm={() => remove(confirming)}
          onClose={() => setConfirming(null)}
        />
      )}
      {(start.isError || disconnect.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {start.isError
            ? messageOf(start.error, 'The sign-in could not be started. Try again, or ask an administrator to look at the runner.')
            : messageOf(disconnect.error, `${title} could not be disconnected. Try again.`)}
        </p>
      )}
      {signIn && !start.isPending && signIn.state === 'waiting' && (
        // By its id, so that a code typed for one attempt is not sent to the next.
        <SignIn key={signIn.id} agent={agent} signIn={signIn} revision={revision} cancel={cancel} />
      )}
      {signIn && !start.isPending && signIn.state !== 'waiting' && (
        <EndedSignIn
          title={title}
          state={signIn.state}
          output={signIn.output}
          isBusy={isChecking || dismiss.isPending || disconnect.isPending}
          onCheck={onCheck}
          onDismiss={() => {
            cancel.reset()
            dismiss.mutate({ agent, revision })
          }}
          onDelete={() => remove(revision)}
        />
      )}
      {(cancel.isError || dismiss.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(cancel.error ?? dismiss.error, 'That did not work. Try again.')}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {title} keeps your sign-in in a file on this server, only for you. Sprout never opens that file, but it is not encrypted:
        whoever runs the server, or can read its backups, could.
      </p>
    </Section>
  )
}

const ended = (title: string): Record<Exclude<AgentSignIn['state'], 'waiting'>, string> => ({
  failed: `${title} could not sign you in. Try again.`,
  timed_out: 'Nobody finished this sign-in within 10 minutes. Try again.',
  cancelled: 'This sign-in was cancelled.',
  unknown: `This sign-in has ended, but Sprout could not find out whether ${title} saved it. Check again, or delete what is there.`,
})

/** What the program printed. Stays at the end, where the news is, as it prints more. */
function Output({ title, text }: { title: string; text: string }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight })
  }, [text])
  if (!text) return null
  return (
    <pre
      ref={box}
      aria-label={`What ${title} printed`}
      className="max-h-96 overflow-y-auto rounded-md border bg-background p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere"
    >
      {text}
    </pre>
  )
}

/** An attempt that connected nothing, as far as is known. Deleting is always offered, in case something was left. */
function EndedSignIn({
  title,
  state,
  output,
  isBusy,
  onCheck,
  onDismiss,
  onDelete,
}: {
  title: string
  state: Exclude<AgentSignIn['state'], 'waiting'>
  output: string
  isBusy: boolean
  onCheck: () => void
  onDismiss: () => void
  onDelete: () => void
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4">
      <p role="alert" className="text-sm">
        {ended(title)[state]}
      </p>
      <Output title={title} text={output} />
      <div className="flex flex-wrap items-center gap-2">
        {state === 'unknown' ? (
          <SettingsButton disabled={isBusy} onClick={onCheck}>
            Check again
          </SettingsButton>
        ) : (
          <SettingsButton disabled={isBusy} onClick={onDismiss}>
            Dismiss
          </SettingsButton>
        )}
        <SettingsButton variant="ghost" disabled={isBusy} onClick={onDelete}>
          Delete sign-in data
        </SettingsButton>
      </div>
    </div>
  )
}

/** What the program prints, its link, and where the code or the key goes. */
function SignIn({
  agent,
  signIn,
  revision,
  cancel,
}: {
  agent: AgentName
  signIn: AgentSignIn
  revision: string
  cancel: ReturnType<typeof useCancelAgentSignIn>
}) {
  const { title } = PROGRAMS[agent]
  const enter = useEnterAgentCode()
  const [code, setCode] = useState('')
  /** See `codeState`. */
  const [sentAt, setSentAt] = useState<string | null>(null)
  const state = codeState(enter.isPending, sentAt, signIn.output)
  const isChecking = state === 'checking'
  const { kind, address, code: shownCode } = waitsFor(agent, signIn.output)
  const isKey = kind === 'key'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!code.trim() || isChecking) return
    enter.mutate({ agent, code: code.trim(), revision }, { onSuccess: () => setSentAt(signIn.output) })
    setCode('')
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border p-4">
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm">
          {
            {
              nothing: `${title} is starting…`,
              code: 'Sign in on Anthropic’s page. It then shows a code to paste below.',
              approval: 'Sign in on OpenAI’s page and enter this code there. Only do that for a sign-in you started here yourself.',
              key: 'Paste a key that you made in your OpenAI account. What agents do with it is billed there.',
            }[kind]
          }
        </p>
        {shownCode && (
          <p className="font-mono text-lg font-medium select-all" aria-label="Code to enter">
            {shownCode}
          </p>
        )}
        {address && (
          <ButtonAnchor data-primary className="settings-link" href={address} target="_blank" rel="noreferrer">
            Open the sign-in page
          </ButtonAnchor>
        )}
        {kind === 'approval' && (
          <p className="text-sm text-muted-foreground">
            If OpenAI refuses the code, allow signing in with device codes in the security settings of ChatGPT. For a workspace there, its
            administrator does that.
          </p>
        )}
      </div>
      <Output title={title} text={signIn.output} />
      {(kind === 'code' || isKey) && (
        <Field
          label={isKey ? 'API key' : `Code for ${title}`}
          type={isKey ? 'password' : 'text'}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={5000}
          hint={
            isKey
              ? `Goes straight to ${title}, which saves it. Sprout keeps no copy. It is first tried when an agent starts.`
              : `Goes straight to ${title}. Sprout does not save it.`
          }
          error={enter.isError ? messageOf(enter.error, 'It could not be passed on. Try again.') : undefined}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {(kind === 'code' || isKey) && (
          <SettingsButton data-primary type="submit" disabled={!code.trim() || isChecking}>
            {isKey ? 'Save key' : 'Send code'}
          </SettingsButton>
        )}
        <SettingsButton variant="ghost" type="button" disabled={cancel.isPending} onClick={() => cancel.mutate({ agent, revision })}>
          Cancel
        </SettingsButton>
        <p role="status" className="text-sm text-muted-foreground">
          {kind === 'approval' ? 'Waiting for you to finish there…' : !enter.isError && codeStatus(state, title, isKey)}
        </p>
      </div>
    </form>
  )
}
