import { type QueryClient, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  type AgentAccounts,
  type ConnectionAccess,
  type ConnectionOwner,
  type IntegrationInput,
  type NotificationSettings,
  type OidcProviderInput,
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
export const invitesQuery = queryOptions({ queryKey: ['invites'], queryFn: api.listInvites })
export const connectedAppsQuery = queryOptions({
  queryKey: ['connected-apps'],
  queryFn: api.listConnectedApps,
})
export const authConfigQuery = queryOptions({ queryKey: ['auth-config'], queryFn: api.getAuthConfig })
export const settingsQuery = queryOptions({ queryKey: ['admin', 'settings'], queryFn: api.getSettings })
/** For administrators only. The API itself looks for one about once a day. */
export const newReleaseQuery = queryOptions({ queryKey: ['admin', 'release'], queryFn: api.getNewRelease, staleTime: 60 * 60_000, retry: false })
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

export const publicProjectQuery = (id: string) =>
  queryOptions({ queryKey: ['public', 'project', id], queryFn: () => api.getPublicProject(id) })
export const publicIssueQuery = (projectId: string, key: string) =>
  queryOptions({ queryKey: ['public', 'issue', projectId, key], queryFn: () => api.getPublicIssue(projectId, key) })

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
// Members and invites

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
      // Your name appears on issues you have commented on.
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
    onSuccess: (profile) => queryClient.setQueryData(profileQuery.queryKey, profile),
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
      void queryClient.invalidateQueries({ queryKey: newReleaseQuery.queryKey })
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
// Notifications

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
