import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  type CommentBody,
  type IssueDraft,
  type IssueNotification,
  type IssuePatch,
  api,
} from './client'

export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: api.getSession,
  staleTime: 5 * 60_000,
})

export const workspacesQuery = queryOptions({ queryKey: ['workspaces'], queryFn: api.listWorkspaces })
export const teamsQuery = queryOptions({ queryKey: ['teams'], queryFn: api.listTeams })
export const membersQuery = queryOptions({ queryKey: ['members'], queryFn: api.listMembers })
export const invitesQuery = queryOptions({ queryKey: ['invites'], queryFn: api.listInvites })
export const labelsQuery = queryOptions({ queryKey: ['labels'], queryFn: api.listLabels })
export const projectsQuery = queryOptions({ queryKey: ['projects'], queryFn: api.listProjects })

export const notificationsQuery = queryOptions({
  queryKey: ['notifications'],
  queryFn: api.listNotifications,
  // There is no push channel yet, so check for new notifications every so often.
  refetchInterval: 30_000,
})

/** Issues for one team, or for the whole workspace when no team is given. */
export const issuesQuery = (teamId?: string) =>
  queryOptions({
    queryKey: ['issues', 'list', teamId ?? 'all'],
    queryFn: () => api.listIssues(teamId),
  })

export const issueQuery = (key: string) =>
  queryOptions({ queryKey: ['issues', 'detail', key], queryFn: () => api.getIssue(key) })

export const inviteQuery = (token: string) =>
  queryOptions({ queryKey: ['invite', token], queryFn: () => api.getInvite(token) })

// ---------------------------------------------------------------------------
// Teams, labels and projects

export function useJoinTeam() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.joinTeam,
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

export function useCreateLabel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createLabel,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: labelsQuery.queryKey }),
  })
}

export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: api.createProject,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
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

// ---------------------------------------------------------------------------
// Issues

export function useCreateIssue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (draft: IssueDraft) => api.createIssue(draft),
    onSuccess: (issue) => {
      queryClient.setQueryData(issueQuery(issue.key).queryKey, issue)
      return queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

export function useUpdateIssue(key: string) {
  const queryClient = useQueryClient()
  const detailKey = issueQuery(key).queryKey
  return useMutation({
    mutationFn: (patch: IssuePatch) => api.updateIssue(key, patch),
    // Apply the change to the open issue immediately so edits feel instant.
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: detailKey })
      const previous = queryClient.getQueryData(detailKey)
      queryClient.setQueryData(detailKey, (issue) => (issue ? { ...issue, ...patch } : issue))
      return { previous }
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(detailKey, context.previous)
    },
    // The response includes the timeline entries the server recorded for the change.
    onSuccess: (issue) => queryClient.setQueryData(detailKey, issue),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['issues', 'list'] }),
  })
}

export function useDeleteIssue(key: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.deleteIssue(key),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: issueQuery(key).queryKey })
      void queryClient.invalidateQueries({ queryKey: notificationsQuery.queryKey })
      return queryClient.invalidateQueries({ queryKey: ['issues', 'list'] })
    },
  })
}

/** Adds a comment, or a reply when `parentId` is set, to an issue's timeline. */
export function useAddComment(key: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (comment: CommentBody) => api.addComment(key, comment),
    onSuccess: (issue) => queryClient.setQueryData(issueQuery(key).queryKey, issue),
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
  apply: (notifications: IssueNotification[], input: TInput) => IssueNotification[],
) {
  const queryClient = useQueryClient()
  const key = notificationsQuery.queryKey
  return useMutation({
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
