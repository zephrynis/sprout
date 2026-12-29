import { useQuery } from '@tanstack/react-query'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { usersQuery, useSetAdmin } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import { PersonAvatar } from './person-avatar'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'

/** Everyone with an account on this installation, and who administers it. */
export function People() {
  const session = useSession()
  const users = useQuery(usersQuery)
  const setAdmin = useSetAdmin()

  return (
    <Section
      title="People"
      description="Everyone with an account here. Administrators can change these settings; it does not give them access to other people's workspaces."
    >
      {users.isPending ? (
        <div className="flex flex-col gap-2">
          <SkeletonBlock label="Loading people" className="h-12" />
          <SkeletonBlock label="Loading people" className="h-12" />
        </div>
      ) : users.isError ? (
        <ErrorState title="People could not be loaded" onRetry={() => users.refetch()} />
      ) : (
        <ul className="rounded-lg border">
          {users.data.map((user) => (
            <li key={user.id} className={row}>
              <PersonAvatar name={user.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {user.name}
                  {user.id === session?.user.id && (
                    <span className="font-normal text-muted-foreground"> (you)</span>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground select-text">{user.email}</p>
              </div>
              {user.isAdmin && <span className="text-xs text-muted-foreground">Administrator</span>}
              {user.id !== session?.user.id && (
                <SettingsButton
                  compact
                  disabled={setAdmin.isPending}
                  onClick={() => setAdmin.mutate({ id: user.id, isAdmin: !user.isAdmin })}
                >
                  {user.isAdmin ? 'Remove administrator' : 'Make administrator'}
                </SettingsButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {setAdmin.isError && (
        <p role="alert" className="text-sm text-destructive">
          That could not be changed. Try again.
        </p>
      )}
    </Section>
  )
}
