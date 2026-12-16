import { IconCheck, IconCopy, IconUserPlus } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { PersonAvatar } from '@/components/inbox/detail-parts'
import { ErrorState, PageHeader } from '@/components/states'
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

export const Route = createFileRoute('/_app/settings')({
  component: SettingsPage,
})

function SettingsPage() {
  const session = useSession()
  const isOwner = session?.role === 'owner'

  return (
    <>
      <PageHeader>
        <h1 className="font-medium">Workspace settings</h1>
      </PageHeader>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-10 p-6">
          <Members isOwner={isOwner} currentUserId={session?.user.id} />
          <Invites isOwner={isOwner} />
        </div>
      </div>
    </>
  )
}

function Section({
  title,
  description,
  action,
  children,
}: {
  title: string
  description: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-start gap-4">
        <div className="flex flex-1 flex-col gap-1">
          <h2 className="text-base font-medium">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

const row = 'flex min-h-12 items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0'

function Members({ isOwner, currentUserId }: { isOwner: boolean; currentUserId?: string }) {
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
              <PersonAvatar name={member.name} className="size-7" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {member.name}
                  {member.id === currentUserId && (
                    <span className="font-normal text-muted-foreground"> (you)</span>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground">{member.email}</p>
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

function Invites({ isOwner }: { isOwner: boolean }) {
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
  const url = `${window.location.origin}/invite/${invite.token}`
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeout)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      // Clipboard access can be denied; the link is selectable, so it can be copied by hand.
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
      <p className="text-sm">
        Copy this link and send it to the people you want to invite.{' '}
        <strong className="font-medium">It will not be shown again.</strong>
      </p>
      <div className="flex items-center gap-2">
        <input
          readOnly
          value={url}
          aria-label="Invite link"
          onFocus={(event) => event.currentTarget.select()}
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs outline-none focus:border-ring"
        />
        <Button variant="outline" size="sm" onClick={copy}>
          {copied ? <IconCheck /> : <IconCopy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  )
}
