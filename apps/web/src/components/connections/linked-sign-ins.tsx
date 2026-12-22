import { IconKeyFilled } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { linkedSignInsQuery, useLinkSignIn, useUnlinkSignIn } from '@/lib/api/queries'
import { fullDate } from '@/lib/dates'
import styles from './connections.module.css'

/** The single sign-on providers someone can use to get into this account. */
export function LinkedSignIns() {
  const signIns = useQuery(linkedSignInsQuery)
  const link = useLinkSignIn()
  const unlink = useUnlinkSignIn()
  /** The sign-in whose Unlink button was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null)

  return (
    <Section title="Sign-in" description="Ways to sign in to this Sprout account, besides a password.">
      {signIns.isPending ? (
        <SkeletonBlock label="Loading sign-ins" className="h-14" />
      ) : signIns.isError ? (
        <ErrorState title="Sign-ins could not be loaded" onRetry={() => signIns.refetch()} />
      ) : signIns.data.identities.length + signIns.data.available.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          This installation has no single sign-on providers.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {signIns.data.identities.map((identity) => (
            <li key={identity.id} className={row}>
              <span className={styles.mark} aria-hidden="true">
                <IconKeyFilled />
              </span>
              <div className={styles.info}>
                <p className="truncate font-medium">
                  {identity.name}
                  {!identity.enabled && <span className="font-normal text-muted-foreground"> (turned off)</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {confirming === identity.id
                    ? `Signing in with ${identity.name} later links it again, if it has the same verified email.`
                    : `Linked ${fullDate(identity.createdAt)}`}
                </p>
              </div>
              <div className={styles.actions}>
                {confirming === identity.id ? (
                  <>
                    <SettingsButton
                      variant="danger"
                      compact
                      disabled={unlink.isPending}
                      onClick={() => unlink.mutate(identity.id, { onSettled: () => setConfirming(null) })}
                    >
                      Confirm unlink
                    </SettingsButton>
                    <SettingsButton variant="ghost" compact onClick={() => setConfirming(null)}>
                      Cancel
                    </SettingsButton>
                  </>
                ) : (
                  <SettingsButton
                    compact
                    onClick={() => {
                      unlink.reset()
                      setConfirming(identity.id)
                    }}
                  >
                    Unlink
                  </SettingsButton>
                )}
              </div>
            </li>
          ))}
          {signIns.data.available.map((provider) => (
            <li key={provider.slug} className={row}>
              <span className={styles.mark} aria-hidden="true">
                <IconKeyFilled />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{provider.name}</p>
                <p className="text-xs text-muted-foreground">Not linked</p>
              </div>
              <SettingsButton
                compact
                disabled={link.isPending}
                onClick={() => link.mutate(provider.slug)}
                aria-label={`Link ${provider.name}`}
              >
                {link.isPending && link.variables === provider.slug ? 'Opening…' : 'Link'}
              </SettingsButton>
            </li>
          ))}
        </ul>
      )}
      {(link.isError || unlink.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(
            link.error ?? unlink.error,
            link.isError ? 'That provider cannot be reached right now. Try again later.' : 'That could not be unlinked. Try again.',
          )}
        </p>
      )}
    </Section>
  )
}
