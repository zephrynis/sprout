import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { PickMenu } from '@/components/ui/option-menu'
import type { ActingAccount, PullRequest } from '@/lib/api/pull-requests'
import styles from './acting-as.module.css'
import type { PullActions } from './use-pull'

/** Whose name an action will carry at the host. With several accounts there, also where to choose. */
export function ActingAs({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  const { account } = actions
  const { accounts = [], problem } = actions.acting ?? {}
  if (!account || problem === 'off') return null
  const label = `Acting as ${account.name}`
  const content = (
    <>
      <Avatar name={account.name} size="sm" className={styles.avatar} aria-hidden="true" />
      <span className={styles.text}>
        <span className={styles.prefix}>Acting as </span>
        {account.name}
      </span>
    </>
  )
  if (accounts.length < 2) {
    return (
      <span className={styles.account} title={`${label} at ${pull.integration.name}`}>
        {content}
      </span>
    )
  }
  return (
    <PickMenu
      label={`Your ${pull.integration.name} accounts`}
      align="end"
      options={accounts.map(({ connectionId, name, usable }) => ({
        value: connectionId,
        label: usable ? name : `${name} (cannot act)`,
        icon: <Avatar name={name} size="sm" className={styles.avatar} />,
      }))}
      value={account.connectionId}
      onChange={(connectionId) => {
        const next = accounts.find((one) => one.connectionId === connectionId)
        if (next) actions.chooseAccount(next)
      }}
      trigger={
        <button type="button" className={styles.account} aria-label={`${label}. Change account`} disabled={actions.isBusy && !actions.accountChangedTo}>
          {content}
          <Icon icon={ArrowDown01Icon} size={14} />
        </button>
      }
    />
  )
}

/** In a dialog, after another account than the one it shows has been chosen elsewhere. */
export function AccountChanged({
  from,
  to,
  onAccept,
}: {
  from: ActingAccount | null
  to: ActingAccount | null
  onAccept: (account: ActingAccount) => void
}) {
  if (!from || !to) return null
  return (
    <div role="alert" className={styles.changed}>
      <p>
        You now act as {to.name}, not {from.name}.
      </p>
      <Button type="button" variant="secondary" size="sm" onClick={() => onAccept(to)}>
        Go on as {to.name}
      </Button>
    </div>
  )
}

/** Why this person cannot do anything here, or not everything, and what to do about it. */
export function ActingProblem({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  const host = pull.integration.name
  const { acting } = actions
  if (!acting) return null
  const accounts = (text: string) => <Link to="/account/connected-accounts">{text}</Link>
  let message: ReactNode = null
  switch (acting.problem) {
    case 'off':
      message = `Changing pull requests at ${host} from Sprout is turned off. An administrator can turn it on.`
      break
    case 'no_account':
      message = <>{accounts(`Connect your ${host} account`)} to comment, review and merge.</>
      break
    case 'identity_only':
      message = (
        <>
          Your {host} account is connected only to say who you are. {accounts('Let Sprout act with it')} to comment, review and merge.
        </>
      )
      break
    case 'expired':
      message = (
        <>
          Your sign-in to {host} has ended. {accounts('Connect it again')} to comment, review and merge.
        </>
      )
      break
    case 'no_access':
      message = `Your account ${acting.account?.name ?? ''} cannot open this repository at ${host}, so you can only read here.`
      break
    default: {
      const missing = acting.abilities?.missing
      if (!missing) return null
      const list = missing.permissions.join(', ')
      message =
        missing.who === 'you' ? (
          <>
            Your connection to {host} may only read. {accounts('Connect it again')} with: {list}.
          </>
        ) : missing.who === 'account' ? (
          `Waiting for the owner of ${pull.repository.name.split('/')[0]} to approve new permissions for the ${host} App: ${list}.`
        ) : (
          `The ${host} App needs more permissions before anything can be done here: ${list}. An administrator can see what to change in Admin settings.`
        )
    }
  }
  return <p className={styles.problem}>{message}</p>
}
