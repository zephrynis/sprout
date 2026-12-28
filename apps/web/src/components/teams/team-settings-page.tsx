import { UserGroupIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { FormFooter } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section } from '@/components/settings/settings-layout'
import { Toggle } from '@/components/settings/toggle'
import { MemberRow } from '@/components/settings/workspace-sections'
import { Avatar } from '@/components/ui/avatar/avatar'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import menuStyles from '@/components/ui/option-menu.module.css'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { useDefaultStatus } from '@/hooks/use-default-status'
import { usePageTitle } from '@/hooks/use-page-title'
import { type Team, type TeamChanges, messageOf } from '@/lib/api/client'
import { membersQuery, teamMembersQuery, useSetTeamMember, useUpdateTeam } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import { TeamIconField } from './team-icon-field'

export function TeamSettingsPage({ team }: { team: Team }) {
  usePageTitle(`Settings · ${team.name}`)
  return (
    <div className="settings" data-wide="">
      <header className="min-h-14">
        <h1 className="font-medium">Settings</h1>
      </header>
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
    <Section title="Pull requests" description="What happens to the team's issues when a pull request is merged.">
      <div className="rounded-lg border p-4">
        <Toggle
          label={`Move issues to ${done}`}
          description={`When the description says that it closes them, such as "Closes ${team.key}-123", and it is merged into the default branch.`}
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
  const people = useQuery(membersQuery)
  const teamMembers = useQuery(teamMembersQuery(team.id))
  const setMember = useSetTeamMember(team.id)
  const inTeam = new Set(teamMembers.data?.map(({ id }) => id))
  const everyone = people.data ?? []
  const members = everyone.filter(({ id }) => inTeam.has(id))
  const isLoaded = people.data && teamMembers.data

  function change(next: string[]) {
    const person = everyone.find(({ id }) => next.includes(id) !== inTeam.has(id))
    if (person) setMember.mutate({ person, isMember: !inTeam.has(person.id) })
  }

  return (
    <Section
      title="Members"
      description="People in the team have it in their sidebar. Everyone in the workspace can open it and work on its issues."
      action={
        isLoaded && (
          <MultiMenu
            label="People in the workspace"
            align="end"
            options={everyone.map((person) => ({
              value: person.id,
              label: person.name,
              icon: <Avatar name={person.name} src={person.avatarUrl ?? undefined} size="sm" className={menuStyles.avatar} />,
            }))}
            value={[...inTeam]}
            onChange={change}
            trigger={
              <SettingsButton data-primary>
                <Icon icon={UserGroupIcon} />
                Edit members
              </SettingsButton>
            }
          />
        )
      }
    >
      {isLoaded ? (
        members.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
            Nobody is in this team.
          </p>
        ) : (
          <ul className="rounded-lg border">
            {members.map((member) => (
              <MemberRow key={member.id} member={member}>
                <SettingsButton compact onClick={() => setMember.mutate({ person: member, isMember: false })}>
                  {member.id === currentUserId ? 'Leave' : 'Remove'}
                </SettingsButton>
              </MemberRow>
            ))}
          </ul>
        )
      ) : people.isError || teamMembers.isError ? (
        <ErrorState
          title="Members could not be loaded"
          onRetry={() => Promise.all([people.refetch(), teamMembers.refetch()])}
        />
      ) : (
        <SkeletonBlock label="Loading members" className="h-12" />
      )}
    </Section>
  )
}
