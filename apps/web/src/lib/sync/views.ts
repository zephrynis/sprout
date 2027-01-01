/**
 * What pages show, put together from the rows: the names behind ids, counts, filters and order. A row is only put
 * together again when it, or something it shows, has changed. Lists and items that come out as before stay the
 * same objects.
 */
import { type InboxNotification, type IssueNotification, type Member, type Project, type Team, relativeTime, toAuthor } from '@/lib/api/client'
import type { HostAccount, ListedPullRequest, PullView } from '@/lib/api/pull-requests'
import type { Issue, IssueRef, Named, PullRequestRef, PullRequestState, SubIssue, WorkspaceStatus } from '@/lib/types'
import type { Copy } from './copy'
import { byCreation, byName, byPlace, compareText } from './order'
import { ENTITIES, type Rows, forEntities } from './rows'
import { keepList, share } from './share'

type WithId<T> = T & { id: string }

/** An issue without its description and timeline, which are empty. */
export interface SyncedIssue extends Issue {
  parent: WithId<IssueRef> | null
  subIssues: WithId<SubIssue>[]
  blockedBy: WithId<IssueRef>[]
  blocking: WithId<IssueRef>[]
  related: WithId<IssueRef>[]
}

export type SyncedNotification =
  | Exclude<InboxNotification, IssueNotification>
  | (IssueNotification & {
      /** For comments, also those that mention someone: how it starts. */
      excerpt: string | null
    })

export interface IssueFilter {
  teamId?: string
  projectId?: string
}

export interface PullFilter {
  view: PullView
  states: PullRequestState[]
}

export interface ShownPulls {
  /** Older finished ones may be missing. */
  truncated: boolean
  pullRequests: ListedPullRequest[]
}

/** How many finished pull requests the API sends at first. Of older ones it says nothing. */
const FINISHED_LIMIT = 500

/** The order in which the API puts what happened at the same moment. */
const KIND = { assignment: 0, mention: 0, comment: 0, status: 0, pull_request: 1, agent: 2 }

export type Views = ReturnType<typeof createViews>

export function createViews(copy: Copy) {
  const dirty = forEntities(() => new Set<string>())
  /** Goes up whenever something about these changes. `key` stands for which issue has which key. */
  const revisions = { ...forEntities(() => 0), key: 0 }
  type Source = keyof typeof revisions
  copy.watch((entity, id) => void dirty[entity].add(id))

  /** The rows that the issues below were put together from. */
  const rows = new Map<string, Rows['issue']>()
  const issues = new Map<string, SyncedIssue>()
  const children = new Map<string, Set<string>>()
  const idByKey = new Map<string, string>()
  let order: string[] = []
  let allIssues: SyncedIssue[] = []

  const nameOf = (entity: 'member' | 'project' | 'label', id: string | null): Named | null => {
    const row = id === null ? undefined : copy.get(entity, id)
    return row ? { id: row.id, name: row.name } : null
  }

  function putTogether(row: Rows['issue']): SyncedIssue {
    const parent = row.parentId === null ? undefined : rows.get(row.parentId)
    const own = children.get(row.id)
    const status = copy.get('status', row.statusId)
    let done = 0
    for (const id of own ?? []) if (rows.get(id)?.status === 'done') done++
    return {
      id: row.id,
      key: row.key,
      teamId: row.teamId,
      title: row.title,
      description: '',
      status: row.status,
      statusId: row.statusId,
      statusName: status?.name ?? '',
      statusPosition: status?.position ?? 0,
      priority: row.priority,
      assignee: nameOf('member', row.assigneeId),
      deadline: row.deadline,
      project: nameOf('project', row.projectId),
      labels: row.labelIds.flatMap((id) => nameOf('label', id) ?? []).sort(byName),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      parent: parent ? { id: parent.id, key: parent.key, title: parent.title, status: parent.status } : null,
      subIssueCount: own?.size ?? 0,
      subIssueDoneCount: done,
      subIssues: [],
      linkedPullRequests: [],
      blockedBy: [],
      blocking: [],
      related: [],
      activity: [],
    }
  }

  function refreshIssues() {
    const again = new Set(dirty.issue)
    let isOrdered = true
    for (const id of dirty.issue) {
      const before = rows.get(id)
      const after = copy.get('issue', id)
      if (before?.parentId !== after?.parentId) {
        if (before?.parentId) children.get(before.parentId)?.delete(id)
        if (after?.parentId) children.set(after.parentId, (children.get(after.parentId) ?? new Set()).add(id))
      }
      if (before?.parentId) again.add(before.parentId)
      if (after?.parentId) again.add(after.parentId)
      if (before?.key !== after?.key || before?.title !== after?.title || before?.status !== after?.status) {
        for (const child of children.get(id) ?? []) again.add(child)
      }
      if (before?.key !== after?.key) {
        revisions.key++
        if (before && idByKey.get(before.key) === id) idByKey.delete(before.key)
      }
      if (before?.createdAt !== after?.createdAt) isOrdered = false
      if (after) rows.set(id, after)
      else rows.delete(id)
    }
    // Once all old keys are gone, as one may have passed from one issue to another.
    for (const id of dirty.issue) {
      const row = rows.get(id)
      if (row) idByKey.set(row.key, id)
    }
    if (dirty.status.size > 0 || dirty.member.size > 0 || dirty.project.size > 0 || dirty.label.size > 0) {
      for (const { id, statusId, assigneeId, projectId, labelIds } of rows.values()) {
        if (
          dirty.status.has(statusId) ||
          (assigneeId !== null && dirty.member.has(assigneeId)) ||
          (projectId !== null && dirty.project.has(projectId)) ||
          labelIds.some((label) => dirty.label.has(label))
        ) {
          again.add(id)
        }
      }
    }
    if (again.size === 0) return
    for (const id of again) {
      const row = rows.get(id)
      if (row) issues.set(id, share(issues.get(id), putTogether(row)))
      else issues.delete(id)
    }
    if (!isOrdered) order = [...rows.values()].sort(byCreation).map(({ id }) => id)
    allIssues = keepList(allIssues, order.map((id) => issues.get(id)!))
  }

  function refresh() {
    if (ENTITIES.every((entity) => dirty[entity].size === 0)) return
    refreshIssues()
    for (const entity of ENTITIES) {
      if (dirty[entity].size > 0) revisions[entity]++
      dirty[entity].clear()
    }
  }

  const known = new Map<string, { at: string; value: unknown }>()
  /** Makes it again only if something it is made from has changed. `now` is for what depends on the time as well. */
  function view<T>(name: string, sources: Source[], make: (before: T | undefined) => T, now = 0): T {
    refresh()
    const at = [now, ...sources.map((source) => revisions[source])].join()
    const before = known.get(name) as { at: string; value: T } | undefined
    if (before?.at === at) return before.value
    const value = make(before?.value)
    known.set(name, { at, value })
    return value
  }

  /** The same for a list whose items are made anew. */
  function list<T extends { id: string }>(name: string, sources: Source[], make: () => T[], now?: number): T[] {
    return view<T[]>(
      name,
      sources,
      (before) => {
        const items = new Map(before?.map((item) => [item.id, item]))
        return keepList(before, make().map((item) => share(items.get(item.id), item)))
      },
      now,
    )
  }

  function idOf(keyOrId: string) {
    refresh()
    return rows.has(keyOrId) ? keyOrId : idByKey.get(keyOrId)
  }

  /** For each project, how many issues each team has in it, and how many of those are done. */
  const progress = () =>
    view('progress', ['issue'], () => {
      const counts = new Map<string, Map<string, { issueCount: number; doneCount: number }>>()
      for (const { projectId, teamId, status } of rows.values()) {
        if (projectId === null) continue
        const byTeam = counts.get(projectId) ?? new Map<string, { issueCount: number; doneCount: number }>()
        const count = byTeam.get(teamId) ?? { issueCount: 0, doneCount: 0 }
        count.issueCount++
        if (status === 'done') count.doneCount++
        counts.set(projectId, byTeam.set(teamId, count))
      }
      return counts
    })

  function projects(teamId?: string): Project[] {
    return list(`projects ${teamId ?? ''}`, ['project', 'team', 'issue'], () => {
      const counts = progress()
      return [...copy.all('project')]
        .filter(({ id, teamIds }) => teamId === undefined || teamIds.includes(teamId) || counts.get(id)?.has(teamId))
        .sort(byName)
        .map(({ teamIds, ...project }) => {
          const total = { issueCount: 0, doneCount: 0 }
          for (const [team, { issueCount, doneCount }] of counts.get(project.id) ?? []) {
            if (teamId !== undefined && team !== teamId) continue
            total.issueCount += issueCount
            total.doneCount += doneCount
          }
          const teams = teamIds.flatMap((id) => copy.get('team', id) ?? []).sort(byName)
          return { ...project, ...total, teams: teams.map(({ id, name, key }) => ({ id, name, key })) }
        })
    })
  }

  /** An issue that was just deleted here can still be named by others. */
  const refsTo = (ids: string[]) =>
    ids
      .flatMap((id) => rows.get(id) ?? [])
      .sort(byCreation)
      .map(({ id, key, title, status }) => ({ id, key, title, status }))

  const keysOf = (ids: string[]) => ids.flatMap((id) => rows.get(id)?.key ?? []).sort(compareText)

  /** Every pull request whose repository is shown, last changed first. */
  const pulls = () =>
    list<ListedPullRequest>('pulls', ['pull', 'repository', 'key'], () =>
      [...copy.all('pull')]
        .sort((a, b) => compareText(b.updatedAt, a.updatedAt) || compareText(b.id, a.id))
        .flatMap(({ repositoryId, reviewers: _reviewers, issueIds, ...pull }) => {
          const repository = copy.get('repository', repositoryId)
          if (!repository) return []
          return { ...pull, repository: { id: repository.id, name: repository.name }, integration: repository.integration, issues: keysOf(issueIds) }
        }),
    )

  function pullRequests({ view: shown, states }: PullFilter, accounts: HostAccount[]): ShownPulls {
    const name = JSON.stringify(['pulls', shown, [...states].sort(), accounts])
    return view<ShownPulls>(name, ['pull', 'repository', 'key'], (before) => {
      const isMine = ({ id, integration }: ListedPullRequest) => {
        const { author, reviewers } = copy.get('pull', id)!
        return accounts.some(
          (account) =>
            account.integrationId === integration.id &&
            (shown === 'created'
              ? author?.id === account.accountId
              : reviewers.some((reviewer) => reviewer.state === 'pending' && reviewer.id === account.accountId)),
        )
      }
      let finished = 0
      const all = pulls()
      for (const { state } of all) if (state === 'merged' || state === 'closed') finished++
      const now = {
        truncated: finished >= FINISHED_LIMIT && (states.includes('merged') || states.includes('closed')),
        pullRequests: keepList(before?.pullRequests, all.filter((pull) => states.includes(pull.state) && (shown === 'all' || isMine(pull)))),
      }
      return before && before.truncated === now.truncated && before.pullRequests === now.pullRequests ? before : now
    })
  }

  /** By issue, the pull requests that are about it, last opened first. */
  const pullsByIssue = () =>
    view('pulls by issue', ['pull', 'repository'], () => {
      const found = new Map<string, PullRequestRef[]>()
      const newestFirst = [...copy.all('pull')].sort((a, b) => compareText(b.openedAt, a.openedAt) || compareText(b.id, a.id))
      for (const { id, repositoryId, number, title, state, checksState, issueIds } of newestFirst) {
        const repository = copy.get('repository', repositoryId)
        if (!repository) continue
        const pull = { id, repository: repository.name, number, title, state, checksState }
        for (const issueId of issueIds) found.set(issueId, [...(found.get(issueId) ?? []), pull])
      }
      return found
    })

  function describe(row: Rows['notification'], now: number): SyncedNotification | null {
    const common = { id: row.id, read: row.read, time: relativeTime(row.createdAt, now) }
    if (row.type === 'agent') {
      const { repositoryIds, pulls: opened, ...run } = row.run
      const names = new Set(repositoryIds.flatMap((id) => copy.get('repository', id)?.name ?? []))
      const about = opened.find(({ repositoryId, number }) => (run.follows === null || number === run.follows) && pullAt(repositoryId, number))
      const issue = row.issueId === null ? undefined : rows.get(row.issueId)
      return {
        ...common,
        type: row.type,
        event: row.event,
        run: {
          ...run,
          repository: names.size > 0 ? [...names].join(', ') : null,
          pullRequest: about ? { id: pullAt(about.repositoryId, about.number)!, number: about.number } : null,
        },
        issue: issue ? { key: issue.key, title: issue.title, status: issue.status } : null,
      }
    }
    if (row.type === 'pull_request') {
      const pull = copy.get('pull', row.pullRequestId)
      const repository = pull && copy.get('repository', pull.repositoryId)
      if (!pull || !repository) return null
      const { id, number, title, state } = pull
      return { ...common, type: row.type, event: row.event, actor: row.actor?.name ?? null, pullRequest: { id, number, title, state, repository: repository.name } }
    }
    const issue = rows.get(row.issueId)
    if (!issue) return null
    const { type, agentRunId, eventId, isReply, target, excerpt } = row
    return {
      ...common,
      type,
      actor: toAuthor(row).actor,
      agentRunId,
      eventId,
      isReply,
      target,
      excerpt,
      issue: { key: issue.key, title: issue.title, status: issue.status },
    }
  }

  const members = (): Member[] =>
    list('members', ['member'], () => [...copy.all('member')].sort(byName).map(({ joinedAt: _joinedAt, ...member }) => member))

  const pullIds = () =>
    view('pull ids', ['pull'], () => new Map([...copy.all('pull')].map(({ id, repositoryId, number }) => [`${repositoryId} ${number}`, id])))
  const pullAt = (repositoryId: string, number: number) => pullIds().get(`${repositoryId} ${number}`)

  return {
    issues(filter: IssueFilter = {}): SyncedIssue[] {
      const { teamId, projectId } = filter
      refresh()
      if (teamId === undefined && projectId === undefined) return allIssues
      return view<SyncedIssue[]>(JSON.stringify(['issues', teamId, projectId]), ['issue', 'status', 'member', 'project', 'label'], (before) =>
        keepList(
          before,
          allIssues.filter((issue) => (teamId === undefined || issue.teamId === teamId) && (projectId === undefined || issue.project?.id === projectId)),
        ),
      )
    },

    idOf,

    /** With its sub-issues, its relations and those of its pull requests that the copy has. */
    issue(keyOrId: string): SyncedIssue | null {
      const id = idOf(keyOrId)
      if (id === undefined) return null
      return view<SyncedIssue>(`issue ${id}`, ['issue', 'status', 'member', 'project', 'label', 'pull', 'repository'], (before) => {
        const { blockedByIds, blockingIds, relatedIds } = rows.get(id)!
        const subIssues = [...(children.get(id) ?? [])].map((child) => rows.get(child)!).sort(byCreation)
        return share(before, {
          ...issues.get(id)!,
          subIssues: subIssues.map(({ id, key, title, status, priority, assigneeId }) => ({ id, key, title, status, statusName: issues.get(id)!.statusName, priority, assignee: nameOf('member', assigneeId) })),
          linkedPullRequests: pullsByIssue().get(id) ?? [],
          blockedBy: refsTo(blockedByIds),
          blocking: refsTo(blockingIds),
          related: refsTo(relatedIds),
        })
      })
    },

    teams: (): Team[] =>
      list('teams', ['team'], () =>
        [...copy.all('team')].sort(byCreation).map(({ id, name, key, icon, color, closeOnMerge, isPrivate, joined }) => ({ id, name, key, icon, color, closeOnMerge, isPrivate, joined })),
      ),
    members,
    /** Everyone in a team, by name. */
    teamMembers: (teamId: string): Member[] =>
      list(`members ${teamId}`, ['member', 'team'], () => {
        const ids = new Set(copy.get('team', copy.real(teamId))?.memberIds)
        return members().filter(({ id }) => ids.has(id))
      }),
    /** Everyone who sees all of these teams, and so can be given an issue there, by name. The same rule as in the API's `access.ts`. */
    peopleOf: (teamIds: string[]): Member[] =>
      list(`people ${teamIds.join()}`, ['member', 'team'], () => {
        const teams = teamIds.flatMap((id) => copy.get('team', copy.real(id)) ?? [])
        return members().filter(({ id, role }) => teams.every(({ isPrivate, memberIds }) => memberIds.includes(id) || (!isPrivate && role !== 'guest')))
      }),
    statuses: (): WorkspaceStatus[] => list('statuses', ['status'], () => [...copy.all('status')].sort(byPlace)),
    labels: (): Named[] => list('labels', ['label'], () => [...copy.all('label')].sort(byName)),
    projects,
    project: (id: string): Project | null => projects().find((project) => project.id === copy.real(id)) ?? null,
    repositories: (): Rows['repository'][] => list('repositories', ['repository'], () => [...copy.all('repository')].sort(byName)),
    pullRequests,
    pullRequest: (id: string): ListedPullRequest | undefined => pulls().find((pull) => pull.id === id),

    /** `now`: what its times are relative to. */
    notifications: (now: number): SyncedNotification[] =>
      list(
        'notifications',
        ['notification', 'issue', 'pull', 'repository'],
        () =>
          [...copy.all('notification')]
            .sort((a, b) => compareText(b.createdAt, a.createdAt) || KIND[a.type] - KIND[b.type] || compareText(b.id, a.id))
            .flatMap((row) => describe(row, now) ?? []),
        now,
      ),
  }
}
