import { IconUserPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type CreatedInvite, type Member, messageOf } from '@/lib/api/client'
import { invitesQuery, useCreateInvite, useRevokeInvite } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import { useMembers, useRemoveMember, useSyncStatus } from '@/lib/sync'
import { CopyField } from './copy-field'
import { PersonAvatar } from './person-avatar'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'

/** Someone in a list of members. `children` go at the end of the row. */
export function MemberRow({ member, children }: { member: Member; children?: ReactNode }) {
  const currentUserId = useSession()?.user.id
  return (
    <li className={row}>
      <PersonAvatar name={member.name} src={member.avatarUrl} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {member.name}
          {member.id === currentUserId && <span className="font-normal text-muted-foreground"> (you)</span>}
        </p>
        <p className="truncate text-xs text-muted-foreground select-text">
          {member.jobTitle ? `${member.jobTitle} · ` : ''}
          {member.email}
        </p>
      </div>
      {children}
    </li>
  )
}

export function Members() {
  const isOwner = useSession()?.role === 'owner'
  const members = useMembers()
  const { state, retry } = useSyncStatus()
  const removeMember = useRemoveMember()
  const [removing, setRemoving] = useState<Member | null>(null)

  return (
    <Section title="Members" description="Everyone who can see and work on this workspace.">
      {!members && state !== 'failed' ? (
        <div className="flex flex-col gap-2">
          <SkeletonBlock label="Loading members" className="h-12" />
          <SkeletonBlock label="Loading members" className="h-12" />
        </div>
      ) : !members ? (
        <ErrorState title="Members could not be loaded" onRetry={retry} />
      ) : (
        <ul className="rounded-lg border">
          {members.map((member) => (
            <MemberRow key={member.id} member={member}>
              <span className="text-xs text-muted-foreground">
                {member.role === 'owner' ? 'Owner' : 'Member'}
              </span>
              {isOwner && member.role === 'member' && (
                <SettingsButton compact onClick={() => setRemoving(member)}>
                  Remove
                </SettingsButton>
              )}
            </MemberRow>
          ))}
        </ul>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          description="They can no longer open this workspace, and leave its teams. Issues assigned to them become unassigned."
          error={removeMember.isError && messageOf(removeMember.error, 'That person could not be removed. Try again.')}
          confirmLabel="Remove"
          isPending={removeMember.isPending}
          onConfirm={() => removeMember.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
          onClose={() => {
            setRemoving(null)
            removeMember.reset()
          }}
        />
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
        <SettingsButton
          data-primary

          disabled={createInvite.isPending}
          onClick={() => createInvite.mutate(undefined, { onSuccess: setCreated })}
        >
          <IconUserPlus />
          {createInvite.isPending ? 'Creating…' : 'Create invite link'}
        </SettingsButton>
      }
    >
      {createInvite.isError && (
        <p role="alert" className="text-sm text-destructive">
          The invite link could not be created. Try again.
        </p>
      )}
      {created && <NewInviteLink invite={created} />}

      {invites.isPending ? (
        <SkeletonBlock label="Loading invite links" className="h-12" />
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
              <SettingsButton
                compact
                disabled={revokeInvite.isPending}
                onClick={() => {
                  revokeInvite.mutate(invite.id)
                  if (invite.id === created?.id) setCreated(null)
                }}
              >
                Revoke
              </SettingsButton>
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
