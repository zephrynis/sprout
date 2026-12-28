import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Issue, Named, WorkspaceStatus } from '@/lib/types'
import {
  type AgentAccounts,
  type CommentBody,
  type ConnectionAccess,
  type ConnectionOwner,
  type InboxNotification,
  type IntegrationInput,
  type IssueDraft,
  type NotificationSettings,
  type IssuePatch,
  type OidcProviderInput,
  type ProjectInput,
  type TeamChanges,
  api,
} from './client'

export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: api.getSession,
  staleTime: 5 * 60_000,
  // Someone may have signed in as another person in another tab, or opened another workspace there.
  refetchOnWindowFocus: 'always',
})

export const workspacesQuery = queryOptions({ queryKey: ['workspaces'], queryFn: api.listWorkspaces })
export const teamsQuery = queryOptions({ queryKey: ['teams'], queryFn: api.listTeams })
export const teamMembersQuery = (teamId: string) =>
  queryOptions({ queryKey: ['teams', teamId, 'members'], queryFn: () => api.listTeamMembers(teamId) })
export const membersQuery = queryOptions({ queryKey: ['members'], queryFn: api.listMembers })
export const invitesQuery = queryOptions({ queryKey: ['invites'], queryFn: api.listInvites })
export const connectedAppsQuery = queryOptions({
  queryKey: ['connected-apps'],
  queryFn: api.listConnectedApps,
})
export const authConfigQuery = queryOptions({ queryKey: ['auth-config'], queryFn: api.getAuthConfig })
export const settingsQuery = queryOptions({ queryKey: ['admin', 'settings'], queryFn: api.getSettings })
export const providersQuery = queryOptions({ queryKey: ['admin', 'providers'], queryFn: api.listProviders })
export const usersQuery = queryOptions({ queryKey: ['admin', 'users'], queryFn: api.listUsers })
export const profileQuery = queryOptions({ queryKey: ['profile'], queryFn: api.getProfile })
export const sessionsQuery = queryOptions({ queryKey: ['account-sessions'], queryFn: api.listSessions })
export const tokensQuery = queryOptions({ queryKey: ['tokens'], queryFn: api.listTokens })
export const linkedSignInsQuery = queryOptions({ queryKey: ['linked-sign-ins'], queryFn: api.listLinkedSignIns })
export const integrationSettingsQuery = queryOptions({
  queryKey: ['admin', 'integrations'],
  queryFn: api.getIntegrationSettings,
})
export const appStatusQuery = (id: string) =>
  queryOptions({ queryKey: ['admin', 'app-status', id], queryFn: () => api.getAppStatus(id), staleTime: 0, retry: false })
export const notificationSettingsQuery = queryOptions({ queryKey: ['notification-settings'], queryFn: api.getNotificationSettings })
export const agentAccountsQuery = queryOptions({ queryKey: ['agent-accounts'], queryFn: api.getAgentAccounts })
export const availableIntegrationsQuery = queryOptions({
  queryKey: ['connections', 'integrations'],
  queryFn: api.listAvailableIntegrations,
})
export const connectionsQuery = (owner: ConnectionOwner) =>
  queryOptions({ queryKey: ['connections', 'list', owner], queryFn: () => api.listConnections(owner) })
/** Fetched each time it is opened: what a connection can reach changes at the service, not here. */
export const repositoriesQuery = (id: string) =>
  queryOptions({ queryKey: ['repositories', id], queryFn: () => api.listRepositories(id), staleTime: 0, retry: false })
export const appSetupQuery = (id: string) =>
  queryOptions({ queryKey: ['app-setup', id], queryFn: () => api.getAppSetup(id), staleTime: 0, retry: false })
export const installationRepositoriesQuery = (setupId: string, installationId: string) =>
  queryOptions({
    queryKey: ['app-setup', setupId, installationId],
    queryFn: () => api.listInstallationRepositories(setupId, installationId),
    retry: false,
    // Coming back to the window must not undo what has been ticked.
    refetchOnWindowFocus: false,
  })
export const statusesQuery = queryOptions({ queryKey: ['statuses'], queryFn: api.listStatuses })
export const labelsQuery = queryOptions({ queryKey: ['labels'], queryFn: api.listLabels })
export const projectsQuery = queryOptions({ queryKey: ['projects', 'list', 'all'], queryFn: () => api.listProjects() })

/** Projects that belong to a team, with progress counted over that team's issues only. */
export const teamProjectsQuery = (teamId: string) =>
  queryOptions({ queryKey: ['projects', 'list', teamId], queryFn: () => api.listProjects(teamId) })

export const projectQuery = (id: string) =>
  queryOptions({ queryKey: ['projects', 'detail', id], queryFn: () => api.getProject(id) })

/** Ids of the projects that anyone on the internet can read. */
export function usePublicProjectIds() {
  const projects = useQuery(projectsQuery).data ?? []
  return new Set(projects.filter((project) => project.publicSince).map((project) => project.id))
}

export const publicProjectQuery = (id: string) =>
  queryOptions({ queryKey: ['public', 'project', id], queryFn: () => api.getPublicProject(id) })
export const publicIssueQuery = (projectId: string, key: string) =>
  queryOptions({ queryKey: ['public', 'issue', projectId, key], queryFn: () => api.getPublicIssue(projectId, key) })

export const notificationsQuery = queryOptions({
  queryKey: ['notifications'],
  queryFn: api.listNotifications,
  // There is no push channel yet, so check for new notifications every so often.
  refetchInterval: 30_000,
})

/** Issues for one team or one project, or for the whole workspace when neither is given. */
export const issuesQuery = (teamId?: string, projectId?: string) =>
  queryOptions({
    queryKey: ['issues', 'list', teamId ?? 'all', projectId ?? 'any'],
    queryFn: () => api.listIssues({ teamId, projectId }),
  })

export const issueQuery = (key: string) =>
  queryOptions({ queryKey: ['issues', 'detail', key], queryFn: () => api.getIssue(key) })

export const inviteQuery = (token: string) =>
  queryOptions({ queryKey: ['invite', token], queryFn: () => api.getInvite(token) })

// ---------------------------------------------------------------------------
// Signing in to Claude Code

/**
 * Shows what a change answered with. A request for the page that is still under way can have been
 * answered before the change, so it is dropped first and cannot bring back what was there.
 */
async function showChanged(queryClient: QueryClient, accounts: AgentAccounts) {
  await queryClient.cancelQueries({ queryKey: agentAccountsQuery.queryKey })
  queryClient.setQueryData(agentAccountsQuery.queryKey, accounts)
}

export function useStartClaudeSignIn() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.startClaudeSignIn,
    onSuccess: (accounts) => showChanged(queryClient, accounts),
    // It may have been refused because the page is out of date.
    onError: () => queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey }),
  })
}

export function useEnterClaudeCode() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.enterClaudeCode,
    // Otherwise the code would stay in the browser's memory with the mutation.
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey }),
  })
}

export function useCancelClaudeSignIn() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.cancelClaudeSignIn,
    onSuccess: (accounts) => showChanged(queryClient, accounts),
    // It may have been refused because the page is out of date.
    onError: () => queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey }),
  })
}

export function useDismissClaudeSignIn() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.dismissClaudeSignIn,
    onSuccess: (accounts) => showChanged(queryClient, accounts),
    // It may have been refused because the page is out of date.
    onError: () => queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey }),
  })
}

export function useDisconnectClaude() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.disconnectClaude,
    // Also after a refusal, which can mean that the page is out of date.
    onSettled: () => queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey }),
  })
}

// ---------------------------------------------------------------------------
// Teams, labels and projects

export function useJoinTeam() {
  const queryClient = useQueryClient()
  return useMutation({
    meta: { failure: 'You could not be added to that team. Try again.' },
    mutationFn: api.joinTeam,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: teamsQuery.queryKey }),
  })
}

export function useLeaveTeam() {
  const queryClient = useQueryClient()
  return useMutation({
    meta: { failure: 'You could not be removed from that team. Try again.' },
    mutationFn: api.leaveTeam,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: teamsQuery.queryKey }),
  })
}

export function useCreateTeam() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createTeam,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: teamsQuery.queryKey }),
  })
}

export function useUpdateTeam(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes: TeamChanges) => api.updateTeam(id, changes),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: teamsQuery.queryKey }),
        // Projects carry the names of their teams.
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
      ]),
  })
}

/** Adds someone to a team, or takes them out. */
export function useSetTeamMember(id: string) {
  const queryClient = useQueryClient()
  const membersKey = teamMembersQuery(id).queryKey
  const show = (person: Named, isMember: boolean) =>
    queryClient.setQueryData(membersKey, (members) => {
      const others = members?.filter((member) => member.id !== person.id)
      return others && isMember ? [...others, person] : others
    })
  return useMutation({
    mutationKey: membersKey,
    meta: { failure: 'The members of this team could not be changed. Try again.' },
    mutationFn: ({ person, isMember }: { person: Named; isMember: boolean }) =>
      isMember ? api.addTeamMember(id, person.id) : api.removeTeamMember(id, person.id),
    // Show the change straight away, and undo it if saving fails.
    onMutate: async ({ person, isMember }) => {
      await queryClient.cancelQueries({ queryKey: membersKey })
      show(person, isMember)
    },
    onError: (_error, { person, isMember }) => show(person, !isMember),
    onSettled: () => {
      // Only after the last of several changes: the server does not know the others yet.
      if (queryClient.isMutating({ mutationKey: membersKey }) > 1) return
      return queryClient.invalidateQueries({ queryKey: teamsQuery.queryKey })
    },
  })
}

export function useCreateLabel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createLabel,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: labelsQuery.queryKey }),
  })
}

/** Statuses show wherever issues do, and their categories say how far projects are. */
function useStatusMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>, failure?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    meta: { failure },
    // One after the other, so that quick moves arrive in order.
    scope: { id: 'statuses' },
    mutationFn,
    onSettled: () => {
      for (const shown of ['issues', 'projects', 'notifications', 'pull-requests']) void queryClient.invalidateQueries({ queryKey: [shown] })
      return queryClient.invalidateQueries({ queryKey: statusesQuery.queryKey })
    },
  })
}
export const useCreateStatus = () => useStatusMutation(api.createStatus, 'The status could not be added. Try again.')
export const useRenameStatus = () =>
  useStatusMutation(({ id, name }: Pick<WorkspaceStatus, 'id' | 'name'>) => api.updateStatus(id, { name }), 'The status could not be renamed. Try again.')
export const useMoveStatus = () =>
  useStatusMutation(
    ({ id, ...place }: Pick<WorkspaceStatus, 'id' | 'category' | 'position'>) => api.updateStatus(id, place),
    'The status could not be moved. Try again.',
  )
export const useDeleteStatus = () => useStatusMutation(api.deleteStatus)

export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createProject,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['projects'] }),
  })
}

export function useSetProjectPublic(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (isPublic: boolean) => api.setProjectPublic(id, isPublic),
    onSuccess: (project) => queryClient.setQueryData(projectQuery(id).queryKey, project),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['projects'] }),
  })
}

export function useUpdateProject(id: string) {
  const queryClient = useQueryClient()
  const detailKey = projectQuery(id).queryKey
  return useMutation({
    meta: { failure: 'The project could not be saved. Try again.' },
    mutationFn: (changes: Partial<ProjectInput>) => api.updateProject(id, changes),
    // Show the change straight away, and put the old value back if saving fails.
    onMutate: async (changes) => {
      await queryClient.cancelQueries({ queryKey: detailKey })
      const previous = queryClient.getQueryData(detailKey)
      // `teamIds` is not a field of the project itself; its teams arrive with the response.
      const { teamIds: _teamIds, ...visible } = changes
      queryClient.setQueryData(detailKey, (project) => (project ? { ...project, ...visible } : project))
      return { previous }
    },
    onError: (_error, _changes, context) => {
      if (context?.previous) queryClient.setQueryData(detailKey, context.previous)
    },
    onSuccess: (project) => queryClient.setQueryData(detailKey, project),
    // A rename also shows on every issue in the project.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects', 'list'] }),
        queryClient.invalidateQueries({ queryKey: ['issues'] }),
      ]),
  })
}

// ---------------------------------------------------------------------------
// Members and invites

export function useRemoveMember() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.removeMember,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: membersQuery.queryKey }),
  })
}

export function useCreateInvite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createInvite,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: invitesQuery.queryKey }),
  })
}

export function useRevokeInvite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.revokeInvite,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: invitesQuery.queryKey }),
  })
}

export function useUpdateAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.updateAccount,
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session)
      // Your name appears in the members list and on issues you are assigned or commented on.
      return queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== sessionQuery.queryKey[0],
      })
    },
  })
}

/** Uploads a new profile picture, or removes it when given null. */
export function useSetAvatar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (image: string | null) => (image === null ? api.removeAvatar() : api.uploadAvatar(image)),
    onSuccess: (profile) => {
      queryClient.setQueryData(profileQuery.queryKey, profile)
      return queryClient.invalidateQueries({ queryKey: membersQuery.queryKey })
    },
  })
}

export function useChangePassword() {
  return useMutation({ mutationFn: api.changePassword })
}

export function useSignOutOthers() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.signOutOthers,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey }),
  })
}

export function useEndSession() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.endSession,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey }),
  })
}

export function useDisconnectApp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.disconnectApp,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: connectedAppsQuery.queryKey }),
  })
}

export function useUnlinkSignIn() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.unlinkSignIn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: linkedSignInsQuery.queryKey }),
  })
}

// ---------------------------------------------------------------------------
// Connections

/** Leaves Sprout for the address the API answers with. The button stays busy until the page is gone. */
const leave = ({ redirectTo }: { redirectTo: string }) => {
  window.location.assign(redirectTo)
  return new Promise<never>(() => {})
}
export const useLinkSignIn = () => useMutation({ mutationFn: (provider: string) => api.linkSignIn(provider).then(leave) })
export const useAuthorizeConnection = () =>
  useMutation({ mutationFn: (input: Parameters<typeof api.authorizeConnection>[0]) => api.authorizeConnection(input).then(leave) })

/** What was read through a connection must not outlast it. */
function forgetPullRequests(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: ['pull-requests'], type: 'inactive' })
  void queryClient.invalidateQueries({ queryKey: ['pull-requests'] })
}

/** For anything that changes a connection: the lists show the outcome. */
function useConnectionMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSettled: () => {
      forgetPullRequests(queryClient)
      return queryClient.invalidateQueries({ queryKey: ['connections'] })
    },
  })
}
export const useConnectWithToken = () => useConnectionMutation(api.connectWithToken)
export const useUpdateConnection = () =>
  useConnectionMutation(({ id, ...changes }: { id: string; name?: string; token?: string; access?: ConnectionAccess }) => api.updateConnection(id, changes))
export const useTestConnection = () => useConnectionMutation(api.testConnection)
export const useDisconnect = () => useConnectionMutation(api.disconnect)
export const useFinishAppSetup = (setupId: string) =>
  useConnectionMutation((input: { installationId: string; repositoryIds: string[] }) => api.finishAppSetup(setupId, input))

// ---------------------------------------------------------------------------
// Admin settings

function useIntegrationMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => {
      forgetPullRequests(queryClient)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: integrationSettingsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ['connections'] }),
      ])
    },
  })
}
/** Adds an integration, or updates the one with `id`. */
export const useSaveIntegration = () =>
  useIntegrationMutation(({ id, ...input }: IntegrationInput & { id?: string }) =>
    id === undefined ? api.createIntegration(input) : api.updateIntegration(id, input),
  )
export const useDeleteIntegration = () => useIntegrationMutation(api.deleteIntegration)
export const useTestIntegration = () => useMutation({ mutationFn: api.testIntegration })
export const useStartGitHubApp = () =>
  useMutation({
    mutationFn: ({ id, ...input }: { id: string; public: boolean; organization?: string }) => api.startGitHubApp(id, input),
  })

export function useUpdateSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.updateSettings,
    onSuccess: (settings) => {
      queryClient.setQueryData(settingsQuery.queryKey, settings)
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
      return queryClient.invalidateQueries({ queryKey: authConfigQuery.queryKey })
    },
  })
}

/** Creates a provider, or updates the one with `id`. */
export function useSaveProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...input }: Partial<OidcProviderInput> & { id?: string }) =>
      id === undefined ? api.createProvider(input as OidcProviderInput) : api.updateProvider(id, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: providersQuery.queryKey }),
  })
}

export function useDeleteProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.deleteProvider,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: providersQuery.queryKey }),
  })
}

export function useTestProvider() {
  return useMutation({ mutationFn: api.testProvider })
}

export function useSetAdmin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, isAdmin }: { id: string; isAdmin: boolean }) => api.setAdmin(id, isAdmin),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usersQuery.queryKey }),
  })
}

export function useCreateToken() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createToken,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey }),
  })
}

export function useRevokeToken() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.revokeToken,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey }),
  })
}

// ---------------------------------------------------------------------------
// Issues

/** A parent shows its sub-issues and they show their parent, so a change to one issue can show on others that were opened. */
const refreshOtherIssues = (queryClient: QueryClient, key: string) =>
  queryClient.invalidateQueries({ queryKey: ['issues', 'detail'], predicate: (query) => query.queryKey[2] !== key })

export function useCreateIssue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (draft: IssueDraft) => api.createIssue(draft),
    // The status that was picked may have been deleted.
    onError: () => queryClient.invalidateQueries({ queryKey: statusesQuery.queryKey }),
    onSuccess: (issue) => {
      queryClient.setQueryData(issueQuery(issue.key).queryKey, issue)
      void refreshOtherIssues(queryClient, issue.key)
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
      return queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

/** `isSilent` is for where the caller shows failures itself. */
export function useUpdateIssue(key: string, { isSilent = false } = {}) {
  const queryClient = useQueryClient()
  const detailKey = issueQuery(key).queryKey
  return useMutation({
    meta: { failure: isSilent ? undefined : `${key} could not be saved. Try again.` },
    mutationFn: (patch: IssuePatch) => api.updateIssue(key, patch),
    // Apply the change to the open issue immediately so edits feel instant.
    onMutate: async ({ confirmPublic: _confirmPublic, ...patch }) => {
      await queryClient.cancelQueries({ queryKey: detailKey })
      const previous = queryClient.getQueryData(detailKey)
      queryClient.setQueryData(detailKey, (issue) => (issue ? { ...issue, ...patch } : issue))
      return { previous }
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(detailKey, context.previous)
      // The status that was picked may have been deleted.
      void queryClient.invalidateQueries({ queryKey: statusesQuery.queryKey })
    },
    // The response includes the timeline entries the server recorded for the change.
    onSuccess: (issue) => {
      queryClient.setQueryData(detailKey, issue)
      void refreshOtherIssues(queryClient, key)
    },
    onSettled: () => {
      // Moving an issue between statuses or projects changes a project's progress.
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
      return queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

/**
 * Changes an issue from a list, where many issues are on screen at once. The change shows
 * in every loaded list straight away, and is undone if saving fails. `isSilent` is for where the caller shows
 * failures itself.
 */
export function useUpdateListedIssue({ isSilent = false } = {}) {
  const queryClient = useQueryClient()
  const lists = { queryKey: ['issues', 'list'] }
  return useMutation({
    meta: { failure: isSilent ? undefined : 'The issue could not be saved, so it is back as it was. Try again.' },
    mutationFn: ({ key, patch }: { key: string; patch: IssuePatch }) => api.updateIssue(key, patch),
    onMutate: async ({ key, patch }) => {
      await queryClient.cancelQueries(lists)
      const previous = queryClient.getQueriesData<Issue[]>(lists)
      queryClient.setQueriesData<Issue[]>(lists, (issues) =>
        issues?.map((issue) => (issue.key === key ? { ...issue, ...patch } : issue)),
      )
      return { previous }
    },
    onError: (_error, _input, context) => {
      for (const [queryKey, issues] of context?.previous ?? []) queryClient.setQueryData(queryKey, issues)
      void queryClient.invalidateQueries({ queryKey: statusesQuery.queryKey })
    },
    onSuccess: (issue) => {
      queryClient.setQueryData(issueQuery(issue.key).queryKey, issue)
      void refreshOtherIssues(queryClient, issue.key)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] })
      return queryClient.invalidateQueries(lists)
    },
  })
}

export function useDeleteIssue(key: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.deleteIssue(key),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: issueQuery(key).queryKey })
      void refreshOtherIssues(queryClient, key)
      void queryClient.invalidateQueries({ queryKey: notificationsQuery.queryKey })
      return queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

/** Adds a comment, or a reply when `parentId` is set, to an issue's timeline. */
export function useAddComment(key: string) {
  const queryClient = useQueryClient()
  return useMutation({
    meta: { failure: 'Your comment could not be sent. Try again.' },
    mutationFn: (comment: CommentBody) => api.addComment(key, comment),
    onSuccess: (issue) => {
      queryClient.setQueryData(issueQuery(key).queryKey, issue)
      // A comment updates the issue, which moves it in lists sorted by that.
      void queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

// ---------------------------------------------------------------------------
// Notifications

/**
 * Builds a notifications mutation that updates the cached inbox straight away
 * and puts it back if the request fails.
 */
function useNotificationsMutation<TInput>(
  mutationFn: (input: TInput) => Promise<void>,
  apply: (notifications: InboxNotification[], input: TInput) => InboxNotification[],
) {
  const queryClient = useQueryClient()
  const key = notificationsQuery.queryKey
  return useMutation({
    meta: { failure: 'Your inbox could not be changed, so it is back as it was. Try again.' },
    mutationFn,
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData(key)
      queryClient.setQueryData(key, (current) => (current ? apply(current, input) : current))
      return { previous }
    },
    onError: (_error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  })
}

/** Shows the change at once, and puts it back if it could not be saved. */
export function useUpdateNotificationSettings() {
  const queryClient = useQueryClient()
  const key = notificationSettingsQuery.queryKey
  return useMutation({
    mutationFn: (changes: Partial<NotificationSettings>) => api.updateNotificationSettings(changes),
    onMutate: (changes) => {
      const previous = queryClient.getQueryData(key)
      queryClient.setQueryData(key, (settings) => (settings ? { ...settings, ...changes } : settings))
      return { previous }
    },
    onError: (_error, _changes, context) => queryClient.setQueryData(key, context?.previous),
    onSuccess: (settings) => queryClient.setQueryData(key, settings),
  })
}

export const useSetNotificationRead = () =>
  useNotificationsMutation(
    ({ id, read }: { id: string; read: boolean }) => api.setNotificationRead(id, read),
    (notifications, { id, read }) =>
      notifications.map((notification) =>
        notification.id === id ? { ...notification, read } : notification,
      ),
  )

export const useMarkAllNotificationsRead = () =>
  useNotificationsMutation(api.markAllNotificationsRead, (notifications) =>
    notifications.map((notification) => ({ ...notification, read: true })),
  )

export const useDeleteNotification = () =>
  useNotificationsMutation(api.deleteNotification, (notifications, id: string) =>
    notifications.filter((notification) => notification.id !== id),
  )

export const useDeleteNotifications = () =>
  useNotificationsMutation(api.deleteNotifications, (notifications, scope: 'all' | 'read') =>
    scope === 'all' ? [] : notifications.filter((notification) => !notification.read),
  )
