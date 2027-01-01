import { IconUserPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
import { MultiMenu } from '@/components/ui/option-menu'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type CreatedInvite, type Member, messageOf } from '@/lib/api/client'
import { invitesQuery, useCreateInvite, useRevokeInvite } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import { useMembers, useRemoveMember, useSetMemberRole, useSyncStatus, useTeams } from '@/lib/sync'
import { CopyField } from './copy-field'
import { PersonAvatar } from './person-avatar'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'

/** Someone in a list of members. `children` go at the end of the row. */
export function MemberRow({ member, children }: { member: Member; children?: ReactNode }) {
  const currentUserId = useSession()?.user.id
  // Guests are not told the email of others.
  const about = [member.jobTitle, member.email].filter(Boolean).join(' · ')
  return (
    <li className={row}>
      <PersonAvatar name={member.name} src={member.avatarUrl} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {member.name}
          {member.id === currentUserId && <span className="font-normal text-muted-foreground"> (you)</span>}
        </p>
        {about && <p className="truncate text-xs text-muted-foreground select-text">{about}</p>}
      </div>
      {children}
    </li>
  )
}

const ROLES = { owner: 'Owner', member: 'Member', guest: 'Guest' }

export function Members() {
  const isOwner = useSession()?.role === 'owner'
  const members = useMembers()
  const { state, retry } = useSyncStatus()
  const removeMember = useRemoveMember()
  const [removing, setRemoving] = useState<Member | null>(null)
  const setRole = useSetMemberRole()
  const [changing, setChanging] = useState<Member | null>(null)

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
                {ROLES[member.role]}
              </span>
              {isOwner && member.role !== 'owner' && (
                <>
                  <SettingsButton compact onClick={() => setChanging(member)}>
                    {member.role === 'guest' ? 'Make member' : 'Make guest'}
                  </SettingsButton>
                  <SettingsButton compact onClick={() => setRemoving(member)}>
                    Remove
                  </SettingsButton>
                </>
              )}
            </MemberRow>
          ))}
        </ul>
      )}
      {changing && (
        <ConfirmDialog
          isPrimary
          title={changing.role === 'guest' ? `Make ${changing.name} a member?` : `Make ${changing.name} a guest?`}
          description={
            changing.role === 'guest'
              ? 'They will see every team that is not private, and can use repositories and agents.'
              : 'They will only see the teams they are in, and cannot use repositories or agents. Private teams that only they could manage pass to you.'
          }
          error={setRole.isError && messageOf(setRole.error, 'That could not be changed. Try again.')}
          confirmLabel={changing.role === 'guest' ? 'Make member' : 'Make guest'}
          isPending={setRole.isPending}
          onConfirm={() => setRole.mutate({ id: changing.id, role: changing.role === 'guest' ? 'member' : 'guest' }, { onSuccess: () => setChanging(null) })}
          onClose={() => {
            setChanging(null)
            setRole.reset()
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          description="They can no longer open this workspace, and leave its teams. Issues assigned to them become unassigned. Private teams that only they could manage pass to you."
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
  const teams = useTeams() ?? []
  const [guestTeams, setGuestTeams] = useState<string[]>([])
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
          onClick={() => createInvite.mutate({ role: 'member', teamIds: [] }, { onSuccess: setCreated })}
        >
          <IconUserPlus />
          {createInvite.isPending ? 'Creating…' : 'Create invite link'}
        </SettingsButton>
      }
    >
      <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
        <p className="min-w-0 flex-1 text-sm">
          Guests
          <span className="block text-xs text-muted-foreground">They only see the teams you pick, and cannot use repositories or agents.</span>
        </p>
        <MultiMenu
          label="Teams for guests"
          align="end"
          empty="No teams yet"
          options={teams.map((team) => ({ value: team.id, label: team.name }))}
          value={guestTeams}
          onChange={setGuestTeams}
          trigger={<SettingsButton>{teams.filter(({ id }) => guestTeams.includes(id)).map(({ name }) => name).join(', ') || 'Pick teams'}</SettingsButton>}
        />
        <SettingsButton
          disabled={createInvite.isPending || guestTeams.length === 0}
          onClick={() =>
            createInvite.mutate(
              { role: 'guest', teamIds: guestTeams },
              {
                onSuccess: (invite) => {
                  setCreated(invite)
                  setGuestTeams([])
                },
              },
            )
          }
        >
          Create guest link
        </SettingsButton>
      </div>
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
                  {invite.role === 'guest' ? `Guest link${invite.teams.length > 0 ? ` for ${invite.teams.map(({ name }) => name).join(', ')}` : ''}` : 'Invite link'}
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
