import { IconUserPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CopyField } from '@/components/copy-field'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { Section, row } from '@/components/settings/settings-layout'
import { ErrorState } from '@/components/arc-app/arc-error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { CreatedInvite } from '@/lib/api/client'
import {
  invitesQuery,
  membersQuery,
  useCreateInvite,
  useRemoveMember,
  useRevokeInvite,
} from '@/lib/api/queries'
import { useSession } from '@/lib/session'

export function Members() {
  const session = useSession()
  const isOwner = session?.role === 'owner'
  const currentUserId = session?.user.id
  const members = useQuery(membersQuery)
  const removeMember = useRemoveMember()
  /** The member whose Remove button was pressed once and is waiting for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null)

  return (
    <Section title="Members" description="Everyone who can see and work on this workspace.">
      {members.isPending ? (
        <div aria-busy="true" aria-label="Loading members" className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : members.isError ? (
        <ErrorState title="Members could not be loaded" onRetry={() => members.refetch()} />
      ) : (
        <ul className="rounded-lg border">
          {members.data.map((member) => (
            <li key={member.id} className={row}>
              <PersonAvatar name={member.name} src={member.avatarUrl} className="size-7" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {member.name}
                  {member.id === currentUserId && (
                    <span className="font-normal text-muted-foreground"> (you)</span>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {member.jobTitle ? `${member.jobTitle} · ` : ''}
                  {member.email}
                </p>
              </div>
              <span className="text-xs text-muted-foreground">
                {member.role === 'owner' ? 'Owner' : 'Member'}
              </span>
              {isOwner &&
                member.role === 'member' &&
                (confirming === member.id ? (
                  <>
                    <Button
                      variant="destructive"
                      size="xs"
                      disabled={removeMember.isPending}
                      onClick={() =>
                        removeMember.mutate(member.id, { onSettled: () => setConfirming(null) })
                      }
                    >
                      Confirm remove
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => setConfirming(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button variant="outline" size="xs" onClick={() => setConfirming(member.id)}>
                    Remove
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {removeMember.isError && (
        <p role="alert" className="text-sm text-destructive">
          That person could not be removed. Try again.
        </p>
      )}
    </Section>
  )
}

const expiryFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

export function Invites() {
  const isOwner = useSession()?.role === 'owner'
  const invites = useQuery({ ...invitesQuery, enabled: isOwner })
  const createInvite = useCreateInvite()
  const revokeInvite = useRevokeInvite()
  /** The invite just created: the only time its link can be shown. */
  const [created, setCreated] = useState<CreatedInvite | null>(null)

  if (!isOwner) {
    return (
      <Section
        title="Invite people"
        description="Only workspace owners can invite people. Ask an owner for an invite link."
      >
        {null}
      </Section>
    )
  }

  return (
    <Section
      title="Invite people"
      description="Anyone with an invite link can join this workspace until the link expires or you revoke it."
      action={
        <Button
          data-arc-primary
          size="sm"
          disabled={createInvite.isPending}
          onClick={() => createInvite.mutate(undefined, { onSuccess: setCreated })}
        >
          <IconUserPlus />
          {createInvite.isPending ? 'Creating…' : 'Create invite link'}
        </Button>
      }
    >
      {createInvite.isError && (
        <p role="alert" className="text-sm text-destructive">
          The invite link could not be created. Try again.
        </p>
      )}
      {created && <NewInviteLink invite={created} />}

      {invites.isPending ? (
        <Skeleton aria-busy="true" aria-label="Loading invite links" className="h-12" />
      ) : invites.isError ? (
        <ErrorState title="Invite links could not be loaded" onRetry={() => invites.refetch()} />
      ) : invites.data.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No active invite links.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {invites.data.map((invite) => (
            <li key={invite.id} className={row}>
              <div className="min-w-0 flex-1">
                <p>
                  Invite link
                  {invite.id === created?.id && (
                    <span className="text-muted-foreground"> (shown above)</span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {invite.createdBy ? `Created by ${invite.createdBy} · ` : ''}
                  expires {expiryFormat.format(new Date(invite.expiresAt))}
                </p>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={revokeInvite.isPending}
                onClick={() => {
                  revokeInvite.mutate(invite.id)
                  if (invite.id === created?.id) setCreated(null)
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function NewInviteLink({ invite }: { invite: CreatedInvite }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
      <p className="text-sm">
        Copy this link and send it to the people you want to invite.{' '}
        <strong className="font-medium">It will not be shown again.</strong>
      </p>
      <CopyField label="Invite link" value={`${window.location.origin}/invite/${invite.token}`} />
    </div>
  )
}
