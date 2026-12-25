import { BotIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import styles from '@/components/connections/connections.module.css'
import { ProviderMark } from '@/components/connections/provider-mark'
import { messageOf } from '@/components/settings/form-footer'
import { SettingsButton } from '@/components/settings/settings-button'
import { Section, SettingsPlaceholder, row } from '@/components/settings/settings-layout'
import { Toggle } from '@/components/settings/toggle'
import { ErrorState } from '@/components/ui/error-state'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import {
  type AgentSettings,
  type Protection,
  agentSettingsQuery,
  protectionQuery,
  useExcludeRepository,
  useLetAgentsIn,
  useUpdateAgentSettings,
} from '@/lib/api/agents'
import { useSession, useViewer } from '@/lib/session'

const ADVICE = [
  'Require a pull request, passing checks, and an approval from someone other than the last person to push. If you work alone, leave out the approval: you can’t approve your own.',
  'Apply the rules to administrators too, and let no app, bot or workflow bypass them.',
  'Don’t let GitHub Actions create or approve pull requests, and make the default workflow token read-only.',
  'Look at every workflow that has secrets or write access, and at self-hosted runners: an agent’s code runs there.',
]

/** Workspace settings for agents, for its owners. */
export function WorkspaceAgentsPage() {
  const session = useSession()
  const isOwner = session?.role === 'owner'
  const settings = useQuery({ ...agentSettingsQuery(useViewer()), enabled: isOwner })
  if (!isOwner) {
    return (
      <SettingsPlaceholder
        title="Agents"
        description="What agents may do in this workspace."
        icon={BotIcon}
        state="Only owners can change this"
        detail="Ask an owner of this workspace. Your own Claude account is in your account settings."
        link={{ to: '/account/agents', label: 'Your agent account' }}
      />
    )
  }
  if (settings.isPending) return <SkeletonBlock label="Loading agents" className="h-60" />
  if (!settings.data) return <ErrorState title="Agents could not be loaded" onRetry={() => settings.refetch()} />
  // Another workspace was opened in another tab. Its switches must not be shown, or pressed, as this one's.
  if (settings.data.workspaceId !== session.workspace.id) {
    if (settings.isFetching) return <SkeletonBlock label="Loading agents" className="h-60" />
    return <ErrorState title="Another workspace was opened in this browser" onRetry={() => window.location.reload()} />
  }
  if (!settings.data.isInstalled) {
    return (
      <SettingsPlaceholder
        title="Agents"
        description="What agents may do in this workspace."
        icon={BotIcon}
        state="Agents are not installed"
        detail="Whoever runs this installation has not set them up."
        link={{ to: '/settings/integrations', label: 'Integrations' }}
      />
    )
  }
  return <Settings settings={settings.data} />
}

function Settings({ settings }: { settings: AgentSettings }) {
  const update = useUpdateAgentSettings()
  // What was just pressed shows at once, and goes back if it could not be saved.
  const shown = { ...settings, ...(update.isPending ? update.variables : {}) }
  const problem = (keys: (keyof AgentSettings)[]) =>
    update.isError &&
    keys.some((key) => key in update.variables) && (
      <p role="alert" className="text-sm text-destructive">
        {messageOf(update.error, 'That could not be saved. Try again.')}
      </p>
    )
  return (
    <>
      <Section title="Agents" description="Members can have an agent work on an issue or review a pull request, each with their own Claude account.">
        <Toggle
          label="Let members start agents"
          description="Turning this off also stops the runs that are going on."
          checked={shown.enabled}
          disabled={update.isPending}
          onChange={(enabled) => update.mutate({ enabled })}
        />
        {problem(['enabled'])}
        <Toggle
          label="Review agents’ drafts automatically"
          description="Once a run has finished, another agent reviews each draft it opened. It uses the Claude account and the code host account of whoever started the run, and only comments."
          checked={shown.reviewDrafts}
          disabled={update.isPending || !shown.enabled}
          onChange={(reviewDrafts) => update.mutate({ reviewDrafts })}
        />
        {problem(['reviewDrafts'])}
      </Section>
      <Repositories settings={settings} />
      <Section
        title="Protect your main branch"
        description="Sprout never merges for an agent. But each push starts the repository’s own workflows before anyone has read the code, and only rules on GitHub can stop those from merging it."
      >
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
          {ADVICE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          Sprout can’t confirm that your workflows are safe. On GitHub’s Free plan, private repositories can’t be protected.
        </p>
      </Section>
      <Section title="Risky permissions" description="Both are off unless you turn them on.">
        <Toggle
          label="Publish to public repositories after opening private ones"
          description="Otherwise a run that has opened a private repository can’t push to a public one. With this on, private code can end up in public, and can’t be taken back."
          checked={shown.allowPrivateToPublic}
          disabled={update.isPending}
          onChange={(allowPrivateToPublic) => update.mutate({ allowPrivateToPublic })}
        />
        <Toggle
          label="Change workflow files"
          description="An agent could then have a workflow read the repository’s secrets, send them anywhere, or merge its own code."
          checked={shown.allowWorkflowChanges}
          disabled={update.isPending}
          onChange={(allowWorkflowChanges) => update.mutate({ allowWorkflowChanges })}
        />
        {problem(['allowPrivateToPublic', 'allowWorkflowChanges'])}
      </Section>
    </>
  )
}

function warningOf(protection: Protection | undefined, branch: string | null, host: string) {
  const name = branch ?? 'the main branch'
  if (protection === 'missing') return `${name} is not protected: nothing on ${host} stops a workflow from merging an agent’s code.`
  if (protection === 'unknown') return `Sprout can’t tell whether ${name} is protected. Unless it is, a workflow could merge an agent’s code.`
  return null
}

function Repositories({ settings }: { settings: AgentSettings }) {
  const protection = useQuery(protectionQuery(useViewer()))
  const exclude = useExcludeRepository()
  const letIn = useLetAgentsIn()
  const isBusy = exclude.isPending || letIn.isPending
  const error = exclude.error ?? letIn.error
  const exclusionOf = (id: string) => settings.excludedRepositories.find(({ repositoryId }) => repositoryId === id)
  const usable = settings.repositories.filter(({ id, problem }) => problem === null && !exclusionOf(id))
  const gone = settings.excludedRepositories.filter(({ repositoryId }) => repositoryId === null)

  const change = (act: () => void) => () => {
    exclude.reset()
    letIn.reset()
    act()
  }
  const keptOut = (by: string | null) => `kept out by ${by ?? 'someone who has left'}`
  const letInButton = (id: string, name: string) => (
    <SettingsButton compact disabled={isBusy} aria-label={`Let agents into ${name}`} onClick={change(() => letIn.mutate(id))}>
      Let agents in
    </SettingsButton>
  )

  return (
    <Section title="Repositories" description="What agents may work in, for people who can change it on GitHub themselves. To ask for a review, being able to read it is enough.">
      {settings.repositories.length + gone.length === 0 ? (
        <p className="text-sm text-muted-foreground">This workspace shows no repositories yet. Choose some under Integrations.</p>
      ) : (
        <ul className="rounded-lg border">
          {settings.repositories.map((repository) => {
            const exclusion = exclusionOf(repository.id)
            const isUsable = !exclusion && repository.problem === null
            const facts = [repository.private ? 'Private' : 'Public', exclusion ? keptOut(exclusion.excludedBy) : isUsable ? 'agents may use it' : 'agents can’t use it']
            const warning = exclusion
              ? null
              : (repository.problem ??
                warningOf(protection.isError ? 'unknown' : protection.data?.[repository.id], repository.defaultBranch, repository.integration.name))
            return (
              <li key={repository.id} className={row}>
                <ProviderMark provider={repository.integration.provider} />
                <div className={styles.info}>
                  <p className="truncate font-medium">{repository.name}</p>
                  <p className="text-xs text-muted-foreground">{facts.join(' · ')}</p>
                  {warning && <p className={`text-xs ${styles.problem}`}>{warning}</p>}
                </div>
                <div className={styles.actions}>
                  {exclusion ? (
                    letInButton(exclusion.id, repository.name)
                  ) : (
                    <SettingsButton compact disabled={isBusy} aria-label={`Keep agents out of ${repository.name}`} onClick={change(() => exclude.mutate(repository.id))}>
                      Keep agents out
                    </SettingsButton>
                  )}
                </div>
              </li>
            )
          })}
          {gone.map((exclusion) => (
            <li key={exclusion.id} className={row}>
              <ProviderMark provider={exclusion.integration.provider} />
              <div className={styles.info}>
                <p className="truncate font-medium">{exclusion.name}</p>
                <p className="text-xs text-muted-foreground">No longer shown here · {keptOut(exclusion.excludedBy)}</p>
              </div>
              <div className={styles.actions}>{letInButton(exclusion.id, exclusion.name)}</div>
            </li>
          ))}
        </ul>
      )}
      {usable.length > 1 && (
        <p className={`text-sm ${styles.problem}`}>Agents can only use one repository for now. Until you keep them out of all but one, nobody can start any.</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {messageOf(error, 'That could not be saved. Try again.')}
        </p>
      )}
    </Section>
  )
}
