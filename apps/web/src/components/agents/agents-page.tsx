import { BotIcon, ComputerTerminal01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import styles from '@/components/connections/connections.module.css'
import { Notice } from '@/components/connections/notice'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, SettingsPlaceholder, row } from '@/components/settings/settings-layout'
import { Badge } from '@/components/ui/badge/badge'
import { ButtonAnchor } from '@/components/ui/button-link'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { Icon } from '@/components/ui/lib/icons'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import type { ClaudeAccount, ClaudeSignIn } from '@/lib/api/client'
import {
  agentAccountsQuery,
  useCancelClaudeSignIn,
  useDisconnectClaude,
  useEnterClaudeCode,
  useStartClaudeSignIn,
} from '@/lib/api/queries'
import { fullDate } from '@/lib/dates'

/** The accounts a person's agents work with. So far that is Claude Code. */
export function AgentsPage() {
  const accounts = useQuery({
    ...agentAccountsQuery,
    // Shows what the program prints soon after it does.
    refetchInterval: (query) => (query.state.data?.claude?.signIn?.state === 'waiting' ? 1500 : false),
  })
  if (accounts.isPending) return <SkeletonBlock label="Loading agents" className="h-14" />
  // An answer that was missed is no reason to take away a sign-in that is under way.
  if (!accounts.data) return <ErrorState title="Agents could not be loaded" onRetry={() => accounts.refetch()} />
  const { claude } = accounts.data
  if (!claude) {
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
  return <ClaudeCode account={claude} />
}

const STATUS = {
  connected: { label: 'Connected', tone: 'success' },
  expired: { label: 'Sign-in ended', tone: 'danger' },
  disconnected: { label: 'Not connected', tone: 'neutral' },
} as const

function ClaudeCode({ account }: { account: ClaudeAccount }) {
  const start = useStartClaudeSignIn()
  const disconnect = useDisconnectClaude()
  /** Disconnect was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState(false)
  const { signIn } = account
  const isConnected = account.status === 'connected'
  const { label, tone } = STATUS[account.status]
  const facts = isConnected
    ? [account.kind, account.expiresAt && `sign-in ends ${fullDate(account.expiresAt)}`].filter(Boolean).join(' · ')
    : 'Use your Claude plan, or pay for API use'

  const connect = (method: 'subscription' | 'console') => {
    disconnect.reset()
    start.mutate(method)
  }

  return (
    <Section
      title="Claude Code"
      description="Agents you start work with your own Claude account. You sign in with Anthropic through Claude Code itself, which runs on this server."
    >
      {disconnect.isSuccess && (
        <Notice tone="success" onClose={() => disconnect.reset()}>
          Claude Code was disconnected and its sign-in was deleted here.
          {disconnect.data.output && (
            <>
              {' '}
              It said: <span className="wrap-anywhere">{disconnect.data.output}</span>
            </>
          )}
        </Notice>
      )}
      <ul className="rounded-lg border">
        <li className={row}>
          <span className={styles.mark}>
            <Icon icon={ComputerTerminal01Icon} size={18} />
          </span>
          <div className={styles.info}>
            <div className={styles.title}>
              <p className="truncate font-medium">Claude Code</p>
              <Badge tone={tone} size="sm" dot pill>
                {label}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{facts}</p>
          </div>
          <div className={styles.actions}>
            {confirming ? (
              <>
                <SettingsButton
                  variant="danger"
                  compact
                  disabled={disconnect.isPending}
                  onClick={() => disconnect.mutate(undefined, { onSettled: () => setConfirming(false) })}
                >
                  {disconnect.isPending ? 'Disconnecting…' : 'Confirm disconnect'}
                </SettingsButton>
                <SettingsButton variant="ghost" compact disabled={disconnect.isPending} onClick={() => setConfirming(false)}>
                  Cancel
                </SettingsButton>
              </>
            ) : isConnected ? (
              <SettingsButton compact onClick={() => setConfirming(true)}>
                Disconnect
              </SettingsButton>
            ) : (
              signIn?.state !== 'waiting' && (
                <>
                  <SettingsButton data-primary compact disabled={start.isPending} onClick={() => connect('subscription')}>
                    {start.isPending ? 'Starting…' : 'Connect Claude Code'}
                  </SettingsButton>
                  <SettingsButton compact disabled={start.isPending} onClick={() => connect('console')}>
                    Use API billing
                  </SettingsButton>
                </>
              )
            )}
          </div>
        </li>
      </ul>
      {(start.isError || disconnect.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {start.isError
            ? messageOf(start.error, 'The sign-in could not be started. Try again, or ask an administrator to look at the runner.')
            : messageOf(disconnect.error, 'Claude Code could not be disconnected. Try again.')}
        </p>
      )}
      {signIn && !start.isPending && <SignIn signIn={signIn} />}
      <p className="text-sm text-muted-foreground">
        Claude Code keeps your sign-in in a file on this server, only for you. Sprout never opens that file, but it is not encrypted:
        whoever runs the server, or can read its backups, could.
      </p>
    </Section>
  )
}

const ENDED: Record<Exclude<ClaudeSignIn['state'], 'waiting'>, string> = {
  failed: 'Claude Code could not sign you in. Try again.',
  timed_out: 'Nobody finished this sign-in within 10 minutes. Try again.',
  cancelled: 'This sign-in was cancelled.',
}

/** What the program prints, its link, and where the code goes. */
function SignIn({ signIn }: { signIn: ClaudeSignIn }) {
  const enter = useEnterClaudeCode()
  const cancel = useCancelClaudeSignIn()
  const [code, setCode] = useState('')
  /** What the program had printed when the code was sent. Until that changes, it is still checking. */
  const [sentAt, setSentAt] = useState<string | null>(null)
  const isChecking = enter.isPending || sentAt === signIn.output
  const address = /https:\/\/\S+/.exec(signIn.output)?.[0]

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!code.trim() || isChecking) return
    enter.mutate(code.trim(), { onSuccess: () => setSentAt(signIn.output) })
    setCode('')
  }

  const output = signIn.output && (
    <pre
      aria-label="What Claude Code printed"
      className="max-h-96 overflow-y-auto rounded-md border bg-background p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere"
    >
      {signIn.output}
    </pre>
  )

  if (signIn.state !== 'waiting') {
    return (
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <p role="alert" className="text-sm">
          {ENDED[signIn.state]}
        </p>
        {output}
        <div>
          <SettingsButton disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Dismiss
          </SettingsButton>
        </div>
      </div>
    )
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border p-4">
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm">
          {address ? 'Sign in on Anthropic’s page. It then shows a code to paste below.' : 'Claude Code is starting…'}
        </p>
        {address && (
          <ButtonAnchor data-primary className="settings-link" href={address} target="_blank" rel="noreferrer">
            Open the sign-in page
          </ButtonAnchor>
        )}
      </div>
      {output}
      <Field
        label="Code for Claude Code"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={5000}
        disabled={!address}
        hint="Goes straight to Claude Code. Sprout does not save it."
        error={enter.isError ? messageOf(enter.error, 'The code could not be passed on. Try again.') : undefined}
      />
      <div className="flex flex-wrap items-center gap-2">
        <SettingsButton data-primary type="submit" disabled={!code.trim() || isChecking}>
          Send code
        </SettingsButton>
        <SettingsButton variant="ghost" type="button" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel
        </SettingsButton>
        <p role="status" className="text-sm text-muted-foreground">
          {isChecking && 'Claude Code is checking the code…'}
        </p>
      </div>
      {cancel.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(cancel.error, 'The sign-in could not be cancelled. Try again.')}
        </p>
      )}
    </form>
  )
}
