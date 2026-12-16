import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import {
  type CommentBody,
  type IssueDraft,
  type IssuePatch,
  type IssueUpdateBody,
  type Named,
  api,
} from './client'

export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: api.getSession,
  staleTime: 5 * 60_000,
})

export const teamsQuery = queryOptions({ queryKey: ['teams'], queryFn: api.listTeams })
export const membersQuery = queryOptions({ queryKey: ['members'], queryFn: api.listMembers })
export const labelsQuery = queryOptions({ queryKey: ['labels'], queryFn: api.listLabels })
export const projectsQuery = queryOptions({ queryKey: ['projects'], queryFn: api.listProjects })

/** Issues for one team, or for the whole workspace when no team is given. */
export const issuesQuery = (teamId?: string) =>
  queryOptions({
    queryKey: ['issues', 'list', teamId ?? 'all'],
    queryFn: () => api.listIssues(teamId),
  })

export const issueQuery = (key: string) =>
  queryOptions({ queryKey: ['issues', 'detail', key], queryFn: () => api.getIssue(key) })

// ---------------------------------------------------------------------------
// The UI names people, labels and projects; the API wants their ids.

function idFor(items: Named[], name: string, kind: string) {
  const match = items.find((item) => item.name === name)
  if (!match) throw new Error(`Unknown ${kind}: ${name}`)
  return match.id
}

async function assigneeId(queryClient: QueryClient, name: string | null) {
  return name === null ? null : idFor(await queryClient.ensureQueryData(membersQuery), name, 'person')
}

async function labelIds(queryClient: QueryClient, names: string[]) {
  const labels = await queryClient.ensureQueryData(labelsQuery)
  return names.map((name) => idFor(labels, name, 'label'))
}

async function toUpdateBody(queryClient: QueryClient, patch: IssuePatch): Promise<IssueUpdateBody> {
  const { assignee, project, labels, ...rest } = patch
  const body: IssueUpdateBody = rest
  if (assignee !== undefined) body.assigneeId = await assigneeId(queryClient, assignee)
  if (labels !== undefined) body.labelIds = await labelIds(queryClient, labels)
  if (project !== undefined) {
    body.projectId =
      project === null
        ? null
        : idFor(await queryClient.ensureQueryData(projectsQuery), project, 'project')
  }
  return body
}

// ---------------------------------------------------------------------------
// Mutations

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

export function useCreateIssue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ assignee, labels, ...draft }: IssueDraft) =>
      api.createIssue({
        ...draft,
        assigneeId: await assigneeId(queryClient, assignee ?? null),
        labelIds: await labelIds(queryClient, labels ?? []),
      }),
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
    mutationFn: async (patch: IssuePatch) =>
      api.updateIssue(key, await toUpdateBody(queryClient, patch)),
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

/** Adds a comment, or a reply when `parentId` is set, to an issue's timeline. */
export function useAddComment(key: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (comment: CommentBody) => api.addComment(key, comment),
    onSuccess: (issue) => queryClient.setQueryData(issueQuery(key).queryKey, issue),
  })
}
