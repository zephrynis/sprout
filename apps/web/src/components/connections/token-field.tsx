import { Input } from '@/components/ui/input/input'
import type { AvailableIntegration, ConnectionAccess, ConnectionOwner } from '@/lib/api/client'
import styles from './connections.module.css'

/** Where to create an access token and what it needs, with the field to paste it in. */
export function TokenField({
  integration,
  owner,
  value,
  onChange,
  error,
  optional = false,
  access,
}: {
  integration: AvailableIntegration
  owner: ConnectionOwner
  value: string
  onChange: (value: string) => void
  error?: string
  /** For replacing one: empty keeps the token already stored. */
  optional?: boolean
  /** What someone's own token is for. A workspace's only ever reads. */
  access?: ConnectionAccess
}) {
  const acts = owner === 'personal' && access === 'act'
  return (
    <>
      <div className={styles.note}>
        <p>
          <a className={styles.link} href={acts ? integration.token.actUrl : integration.token.url} target="_blank" rel="noreferrer">
            Create a token at {new URL(integration.baseUrl).host}
          </a>{' '}
          with:
        </p>
        <ul className={styles.permissions}>
          {(acts ? integration.token.actPermissions : integration.token.permissions).map((permission) => (
            <li key={permission}>{permission}</li>
          ))}
        </ul>
        <p>
          {integration.token.hint}
          {owner === 'workspace' && ' Best from an account kept for this, so it keeps working when someone leaves.'}
        </p>
      </div>
      <Input
        label={optional ? 'New access token' : 'Access token'}
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        description={optional ? 'Leave empty to keep the current token.' : 'Sprout tries it before saving, and never shows it again.'}
        error={error}
      />
    </>
  )
}
