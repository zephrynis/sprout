/**
 * The open workspace, as this browser keeps it. Hooks read from that copy without a request and draw again when
 * something in it changes. Changes show at once, and are taken back if they are refused. See `docs/sync.md`.
 *
 * What a hook returns stays the same object until something in it changes, so it can be a dependency of others.
 */
export type { SyncStatus } from './engine'
export {
  type DocDetail,
  type IssueDetail,
  type PullRequests,
  readIssue,
  useAddComment,
  useCopyViewer,
  useCreateDoc,
  useCreateIssue,
  useCreateLabel,
  useCreateProject,
  useCreateStatus,
  useCreateTeam,
  useDeleteDoc,
  useDeleteIssue,
  useDeleteNotification,
  useDeleteNotifications,
  useDeleteStatus,
  useDocDetail,
  useDocs,
  useIssue,
  useIssueDetail,
  useIssues,
  useJoinTeam,
  useLabels,
  useLeaveTeam,
  useMarkAllNotificationsRead,
  useMembers,
  useMoveStatus,
  useNotifications,
  useProject,
  useProjects,
  usePullRequest,
  usePullRequests,
  useRemoveMember,
  useRenameStatus,
  useRepositories,
  useSetNotificationRead,
  useSetProjectPublic,
  useSetTeamMember,
  useStatuses,
  useSyncStatus,
  useTeam,
  useTeamMembers,
  useTeams,
  useUpdateDoc,
  useUpdateIssue,
  useUpdateListedIssue,
  useUpdateProject,
  useUpdateTeam,
} from './hooks'
export type { Rows } from './rows'
export type { IssueFilter, PullFilter, SyncedDoc, SyncedIssue, SyncedNotification } from './views'
/** An id for a new issue, to open it before it is saved. */
export { randomId as newIssueId } from '@/lib/random-id'
