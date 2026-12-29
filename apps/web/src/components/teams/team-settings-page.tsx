import { UserAdd01Icon } from '@hugeicons/core-free-icons'
import { useState, type FormEvent } from 'react'
import { FormFooter } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section } from '@/components/settings/settings-layout'
import { Toggle } from '@/components/settings/toggle'
import { MemberRow } from '@/components/settings/workspace-sections'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Field } from '@/components/ui/field'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import menuStyles from '@/components/ui/option-menu.module.css'
import { useDefaultStatus } from '@/hooks/use-default-status'
import { usePageTitle } from '@/hooks/use-page-title'
import { type Member, type Team, type TeamChanges, messageOf } from '@/lib/api/client'
import { useSession } from '@/lib/session'
import { useLeaveTeam, useMembers, useSetTeamMember, useTeamMembers, useUpdateTeam } from '@/lib/sync'
import { TeamIconField } from './team-icon-field'

export function TeamSettingsPage({ team }: { team: Team }) {
  usePageTitle(`Settings · ${team.name}`)
  return (
    <div className="settings" data-wide="">
      <h1 className="sr-only">Settings</h1>
      <div className="flex-1 overflow-y-auto">
        <div className="settings-body">
          <TeamDetails team={team} />
          <TeamMembers team={team} />
          <TeamPullRequests team={team} />
        </div>
      </div>
    </div>
  )
}

function TeamDetails({ team }: { team: Team }) {
  const update = useUpdateTeam(team.id)
  const [changes, setChanges] = useState<TeamChanges>({})
  const shown = { ...team, ...changes }
  const name = shown.name.trim()
  const changed = name !== team.name || shown.icon !== team.icon || shown.color !== team.color

  function edit(change: TeamChanges) {
    setChanges((current) => ({ ...current, ...change }))
    update.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    update.mutate(changes, { onSuccess: () => setChanges({}) })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex gap-3">
        <TeamIconField team={shown} onChange={edit} />
        <div className="flex-1">
          <Field
            label="Name"
            value={shown.name}
            onChange={(event) => edit({ name: event.target.value })}
            maxLength={60}
            autoComplete="off"
            error={name ? undefined : 'Enter a name.'}
          />
        </div>
      </div>
      <FormFooter
        label="Save changes"
        pendingLabel="Saving…"
        pending={update.isPending}
        disabled={!changed || !name}
        error={update.isError ? messageOf(update.error, 'The team could not be saved. Try again.') : undefined}
        success={update.isSuccess ? 'Saved.' : undefined}
      />
    </form>
  )
}

function TeamPullRequests({ team }: { team: Team }) {
  const update = useUpdateTeam(team.id)
  const done = useDefaultStatus('done')
  return (
    <Section title="Pull requests">
      <div className="rounded-lg border p-4">
        <Toggle
          label={`Move issues to ${done}`}
          description={`When a pull request that says it closes them, such as "Closes ${team.key}-123", is merged into the default branch.`}
          checked={(update.isPending ? update.variables : team).closeOnMerge === true}
          disabled={update.isPending}
          onChange={(closeOnMerge) => update.mutate({ closeOnMerge })}
        />
      </div>
      {update.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(update.error, 'That could not be saved. Try again.')}
        </p>
      )}
    </Section>
  )
}

function TeamMembers({ team }: { team: Team }) {
  const currentUserId = useSession()?.user.id
  const everyone = useMembers() ?? []
  const members = useTeamMembers(team.id) ?? []
  const setMember = useSetTeamMember(team.id)
  const leave = useLeaveTeam()
  const inTeam = members.map(({ id }) => id)
  // Those who were not in the team when the menu was opened. Whoever is added stays in it, ticked, so that nothing moves.
  const [candidates, setCandidates] = useState<Member[]>([])

  return (
    <Section
      title="Members"
      action={
        <MultiMenu
          label="Add members"
          align="end"
          empty="Everyone is in this team"
          onOpenChange={(isOpen) => isOpen && setCandidates(everyone.filter(({ id }) => !inTeam.includes(id)))}
          options={candidates.map((person) => ({
            value: person.id,
            label: person.name,
            icon: <Avatar name={person.name} src={person.avatarUrl ?? undefined} size="sm" className={menuStyles.avatar} />,
          }))}
          value={inTeam}
          onChange={(next) => {
            const person = candidates.find(({ id }) => next.includes(id) !== inTeam.includes(id))
            if (person) setMember.mutate({ userId: person.id, isMember: next.includes(person.id) })
          }}
          trigger={
            <SettingsButton data-primary>
              <Icon icon={UserAdd01Icon} />
              Add members
            </SettingsButton>
          }
        />
      }
    >
      {members.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          Nobody is in this team.
        </p>
      ) : (
        <ul className="rounded-lg border">
          {members.map((member) => (
            <MemberRow key={member.id} member={member}>
              <SettingsButton
                compact
                onClick={(event) => {
                  // This button goes with its row, so the focus moves to "Add members".
                  event.currentTarget.closest('section')?.querySelector('button')?.focus()
                  if (member.id === currentUserId) leave.mutate(team.id)
                  else setMember.mutate({ userId: member.id, isMember: false })
                }}
              >
                {member.id === currentUserId ? 'Leave' : 'Remove'}
              </SettingsButton>
            </MemberRow>
          ))}
        </ul>
      )}
    </Section>
  )
}
