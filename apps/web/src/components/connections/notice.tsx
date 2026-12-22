import type { ReactNode } from 'react'
import { SettingsButton } from '@/components/settings/settings-button'
import styles from './connections.module.css'

/** Tells someone how it went when they return from another site. */
export function Notice({ tone, onClose, children }: { tone: 'success' | 'error'; onClose: () => void; children: ReactNode }) {
  return (
    <div className={styles.notice} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <div>{children}</div>
      <SettingsButton variant="ghost" compact onClick={onClose}>
        Dismiss
      </SettingsButton>
    </div>
  )
}

/** What the API adds to the address when it sends someone back. */
export interface ReturnSearch {
  connected?: string
  linked?: string
  created?: string
  setup?: string
  error?: string
}

export function readReturnSearch(search: Record<string, unknown>): ReturnSearch {
  const result: ReturnSearch = {}
  for (const key of ['connected', 'linked', 'created', 'setup', 'error'] as const) {
    const value = search[key]
    if (typeof value === 'string') result[key] = value
  }
  return result
}

/** What to say for each reason connecting or linking can fail. */
const ERRORS: Record<string, string> = {
  expired: 'That attempt expired, was already used, or was started by someone else. Try again.',
  denied: 'It was cancelled or refused at the service.',
  failed: 'The service did not accept the sign-in. Try again, or ask an administrator to check how it is set up.',
  unreachable: 'The service could not be reached. Try again in a moment.',
  different_account: 'You signed in with a different account from the one this connection uses. To use that account, add it as a new connection.',
  not_owner: 'Only workspace owners can connect a service to the workspace.',
  // From linking a single sign-on provider
  provider_unavailable: 'That sign-in provider could not be reached. Try again later.',
  provider_denied: 'Linking was cancelled or refused at the provider.',
  sign_in_expired: 'That attempt expired or was already used. Try again.',
  sign_in_failed: 'Sprout could not confirm the sign-in with the provider. Try again.',
  identity_taken: 'That sign-in is already linked to another Sprout account.',
}

export const returnError = (code: string) => ERRORS[code] ?? 'That did not work. Try again.'
