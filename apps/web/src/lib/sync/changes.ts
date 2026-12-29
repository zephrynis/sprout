/**
 * Changing things: each change shows at once, goes to the endpoint that has always made it, and is taken back if
 * that refuses. Changes to the same thing are sent one after the other, in the order in which they were made.
 */
import {
  type CommentBody,
  ConnectionError,
  type IssueDraft,
  type IssuePatch,
  type Project,
  type ProjectInput,
  type Team,
  type TeamChanges,
  type WireIssue,
  toIssue,
  toIssueBody,
  toProjectBody,
  uploadFile,
} from '@/lib/api/client'
import { given } from '@/lib/given'
import type { Theme } from '@/lib/theme'
import type { Issue, IssueStatus, Named, RelationType, WorkspaceStatus } from '@/lib/types'
import type { Copy } from './copy'
import { byPlace } from './order'
import { type Effect, type Layer, type Names, effect, patch } from './pending'
import type { Rows } from './rows'

interface Answer<T> {
  data: T
  /** One that has the change. Null if the API did not say. */
  version: number | null
}
export type Send = <T>(method: string, path: string, body?: unknown) => Promise<Answer<T>>

/** What is kept of issues apart from the copy: their descriptions and timelines. */
export interface Details {
  /** Stops reading an issue, as what is on its way may be from before a change. Returns what puts the answer to that change there. */
  hold: (key: string) => Promise<(issue: Issue) => void>
  forget: (key: string) => void
}

interface Outside {
  send: Send
  details: Details
  findIssue: (keyOrId: string) => string | undefined
  /** The id of whoever makes the changes. */
  me: string
  isOnline: () => boolean
  now: () => number
  newId: () => string
  /** The API has made a change that the copy still lacks. */
  onMade: () => void
}

interface Change<T, R> {
  /** Ids of what it changes. */
  about: string[]
  /** Ids of what it names, and what may still have to be created before that. */
  needs?: string[]
  /** The id of what it creates. */
  creates?: string
  shows: Omit<Layer, 'answer'>
  request: () => Promise<Answer<T>>
  /** Whatever takes time once the answer is there. */
  prepare?: (data: T) => Promise<void>
  /** Runs in the same step in which the answer takes the place of what was shown. */
  made: (data: T) => { result: R } & Pick<Partial<Layer>, 'effects' | 'creation'>
}

export type SyncChanges = ReturnType<typeof createChanges>

const segment = encodeURIComponent
/** The API gives them to new teams in turn. */
const TEAM_COLORS = ['#22d3ee', '#f87171', '#a3e635', '#c084fc', '#fbbf24']
const NOTIFICATIONS = 'notifications'
const STATUSES = 'statuses'
const PREFERENCES = 'preferences'

/** What another issue is to one, seen from the other. */
const MIRRORED = { blocked_by: 'blocking', blocking: 'blocked_by', related: 'related' } as const satisfies Record<RelationType, RelationType>

const idIn = (named: Named | null | undefined) => (named === undefined ? undefined : (named?.id ?? null))

export function createChanges(copy: Copy, { send, details, findIssue, me, isOnline, now, newId, onMade }: Outside) {
  /** For each id, the last request about it. */
  const queues = new Map<string, Promise<unknown>>()
  /** Why something that was shown does not exist after all. */
  const refused = new Map<string, unknown>()

  const today = () => new Date(now()).toISOString()
  const requireConnection = () => {
    if (!isOnline()) throw new ConnectionError('You are offline. Changes can be made again once you are connected.')
  }

  async function change<T, R>({ about, needs = [], creates, shows, request, prepare, made }: Change<T, R>): Promise<R> {
    requireConnection()
    if (creates) refused.delete(creates)
    const layer = copy.show(shows)
    const before = [...about, ...needs].map((id) => queues.get(id))
    const sent = (async () => {
      await Promise.allSettled(before)
      try {
        // Without an answer it was taken back as well, but can have been created all the same.
        for (const id of [...about, ...needs]) if (refused.has(id) && !copy.isCopied('issue', id)) throw refused.get(id)
        requireConnection()
        return await request()
      } catch (error) {
        if (creates) refused.set(creates, error)
        throw error
      }
    })()
    for (const id of about) queues.set(id, sent)
    try {
      const { data, version } = await sent
      await prepare?.(data)
      const { result, ...better } = made(data)
      if (copy.keep(layer, version, better)) onMade()
      return result
    } catch (error) {
      copy.takeBack(layer)
      throw error
    } finally {
      for (const id of about) if (queues.get(id) === sent) queues.delete(id)
    }
  }

  /** For whatever answers with an issue. Its description and timeline go straight to where pages read them. */
  function changeIssue(input: Omit<Change<WireIssue, Issue>, 'prepare' | 'made'>, better: (issue: WireIssue) => Pick<Partial<Layer>, 'effects' | 'creation'> = () => ({})) {
    let show: (issue: Issue) => void
    return change<WireIssue, Issue>({
      ...input,
      prepare: async ({ key }) => {
        show = await details.hold(key)
      },
      made: (wire) => {
        const issue = toIssue(wire)
        show(issue)
        return { result: issue, ...better(wire) }
      },
    })
  }

  /** What the API does as well: a project with work in a team belongs to it. */
  const linkProject = (project: Named | null | undefined, teamId: string | undefined): Effect[] =>
    project && teamId
      ? [patch('project', project.id, ({ teamIds }, { real }) => (teamIds.includes(real(teamId)) ? {} : { teamIds: [...teamIds, real(teamId)] }))]
      : []

  const updated = ({ updatedAt }: Rows['issue'], at: string) => ({ updatedAt: at > updatedAt ? at : updatedAt })
  const namedIn = ({ assignee: _assignee, project, labels }: Pick<IssuePatch, 'assignee' | 'project' | 'labels'>) => [
    ...(project ? [project.id] : []),
    ...(labels ?? []).map(({ id }) => id),
  ]
  /** Ids that were made here give way to the real ones, which are known by the time something is sent. */
  const issueBody = (input: IssuePatch & Partial<IssueDraft>, parentId: string | null | undefined) => {
    const { labelIds, projectId, ...body } = toIssueBody(input) as Record<string, unknown> & { labelIds?: string[]; projectId?: string | null }
    return given({
      ...body,
      labelIds: labelIds?.map(copy.real),
      projectId: projectId && copy.real(projectId),
      teamId: input.teamId && copy.real(input.teamId),
      parentKey: parentId,
    })
  }
  /** Undefined and null as they are. An issue that the copy does not have goes by what is known of it. */
  const parentIn = (parent: IssuePatch['parent']) => parent && (findIssue(parent.id ?? parent.key) ?? parent.id ?? parent.key)

  /** Shows something under an id made here until the API has given it one. */
  function create<E extends 'team' | 'label' | 'project', T extends { id: string }>(entity: E, path: string, row: Rows[E], request: { needs?: string[]; body: () => unknown }) {
    return change<T, T>({
      about: [row.id],
      creates: row.id,
      needs: request.needs,
      shows: { effects: [effect(entity, row.id, () => row)] },
      request: () => send<T>('POST', path, request.body()),
      made: (data) => {
        copy.rename(row.id, data.id)
        return { result: data, effects: [effect(entity, data.id, (known) => known ?? { ...row, id: data.id })] }
      },
    })
  }

  /** Two issues have one relation at most, so another one takes its place. */
  function putRelation(id: string, otherId: string, type: RelationType | null, at: string) {
    const put = (ids: string[], isIn: boolean) => [...ids.filter((one) => one !== otherId), ...(isIn ? [otherId] : [])]
    return patch('issue', id, (row) => ({
      blockedByIds: put(row.blockedByIds, type === 'blocked_by'),
      blockingIds: put(row.blockingIds, type === 'blocking'),
      relatedIds: put(row.relatedIds, type === 'related'),
      ...updated(row, at),
    }))
  }

  const putInTeam = (id: string, userId: string, isMember: boolean) =>
    patch('team', id, ({ joined, memberIds }) => {
      const others = memberIds.filter((one) => one !== userId)
      return { joined: userId === me ? isMember : joined, memberIds: isMember ? [...others, userId] : others }
    })

  const inCategory = (category: IssueStatus | undefined) => [...copy.all('status')].filter((status) => status.category === category).sort(byPlace)
  const patchIssuesWith = (id: string, fields: Partial<Rows['issue']>) =>
    [...copy.all('issue')].filter(({ statusId }) => statusId === id).map((issue) => patch('issue', issue.id, () => fields))
  const changeStatus = (id: string, input: Partial<Omit<WorkspaceStatus, 'id'>>, effects: Effect[]) =>
    change<void, void>({ about: [STATUSES], shows: { effects }, request: () => send('PATCH', `/statuses/${segment(id)}`, input), made: () => ({ result: undefined }) })

  const changeNotifications = (effects: Effect[], method: string, path: string, body?: unknown) =>
    change<void, void>({ about: [NOTIFICATIONS], shows: { effects }, request: () => send(method, path, body), made: () => ({ result: undefined }) })

  return {
    /** Sent again with the same `id`, it finds the issue that may have been created although no answer came. */
    createIssue(draft: IssueDraft & { id: string }): Promise<Issue> {
      const { id, title, priority = 'none', description, teamId } = draft
      const status = draft.statusId === undefined ? inCategory('todo')[0] : copy.get('status', draft.statusId)
      const parentId = parentIn(draft.parent) ?? null
      const at = today()
      const row = ({ keyOf, real }: Names): Rows['issue'] => ({
        id,
        key: keyOf(id),
        teamId: real(teamId),
        title,
        status: status?.category ?? 'todo',
        statusId: status?.id ?? '',
        priority,
        assigneeId: draft.assignee?.id ?? null,
        projectId: draft.project ? real(draft.project.id) : null,
        parentId,
        deadline: draft.deadline ?? null,
        labelIds: (draft.labels ?? []).map((label) => real(label.id)),
        blockedByIds: [],
        blockingIds: [],
        relatedIds: [],
        createdAt: at,
        updatedAt: at,
      })
      const link = linkProject(draft.project, teamId)
      return changeIssue(
        {
          creates: id,
          // One at a time in each team, so that they get their numbers in this order.
          about: [id, `new in ${teamId}`, ...(parentId ? [parentId] : [])],
          needs: [teamId, ...namedIn(draft)],
          shows: {
            effects: [effect('issue', id, (known, names) => known ?? row(names)), ...link],
            creation: { id, teamId, number: null },
            text: { issueId: id, description },
          },
          request: () => send<WireIssue>('POST', '/issues', issueBody(draft, parentId ?? undefined)),
        },
        ({ key, title, createdAt, updatedAt }) => ({
          effects: [effect('issue', id, (known, names) => known ?? { ...row(names), key, title, createdAt, updatedAt }), ...link],
          creation: { id, teamId, number: Number(key.split('-').at(-1)) },
        }),
      )
    },

    updateIssue(keyOrId: string, input: IssuePatch): Promise<Issue> {
      const id = findIssue(keyOrId) ?? keyOrId
      const { title, statusId, priority, deadline, assignee, project, labels, parent, description } = input
      const status = statusId === undefined ? undefined : copy.get('status', statusId)?.category
      const issue = copy.get('issue', id)
      const parentId = parentIn(parent)
      const at = today()
      return changeIssue({
        about: [id, ...(parent === undefined ? [] : [parentId, issue?.parentId].filter((one) => typeof one === 'string'))],
        needs: namedIn(input),
        shows: {
          effects: [
            patch('issue', id, (row, { real }) => ({
              ...given({ title, status, statusId, priority, deadline, parentId, assigneeId: idIn(assignee) }),
              ...given({ projectId: project ? real(project.id) : project, labelIds: labels?.map((label) => real(label.id)) }),
              ...updated(row, at),
            })),
            ...linkProject(project, issue?.teamId),
          ],
          text: { issueId: id, description },
        },
        request: () => send<WireIssue>('PATCH', `/issues/${segment(id)}`, issueBody(input, parentId)),
      })
    },

    /** Says what another issue is to one, or with null that it is nothing any more. Both take ids. */
    setRelation({ id, otherId, type }: { id: string; otherId: string; type: RelationType | null }): Promise<Issue> {
      const at = today()
      const path = `/issues/${segment(id)}/relations/${segment(otherId)}`
      return changeIssue({
        about: [id, otherId],
        shows: { effects: [putRelation(id, otherId, type, at), putRelation(otherId, id, type && MIRRORED[type], at)] },
        request: () => (type ? send<WireIssue>('PUT', path, { type }) : send<WireIssue>('DELETE', path)),
      })
    },

    deleteIssue(keyOrId: string): Promise<void> {
      const id = findIssue(keyOrId) ?? keyOrId
      const key = copy.get('issue', id)?.key ?? keyOrId
      return change<void, void>({
        about: [id],
        shows: { effects: [effect('issue', id, () => undefined)] },
        request: () => send('DELETE', `/issues/${segment(id)}`),
        made: () => {
          details.forget(key)
          return { result: undefined }
        },
      })
    },

    addComment(keyOrId: string, { body, files, parentId }: CommentBody): Promise<Issue> {
      const id = findIssue(keyOrId) ?? keyOrId
      const at = today()
      const path = `/issues/${segment(id)}`
      const attachments = files.map(({ name, size }) => ({ name, size }))
      return changeIssue({
        about: [id],
        shows: {
          effects: [patch('issue', id, (row) => updated(row, at))],
          text: { issueId: id, comment: { id: newId(), body, attachments, parentId } },
        },
        request: async () => {
          const attachmentIds: string[] = []
          for (const [index, file] of files.entries()) {
            const { data } = await send<{ id: string; uploadUrl: string }>('POST', `${path}/attachments`, attachments[index])
            await uploadFile(data.uploadUrl, file)
            attachmentIds.push(data.id)
          }
          return send<WireIssue>('POST', `${path}/comments`, { body, attachmentIds, parentId })
        },
      })
    },

    createProject(input: ProjectInput): Promise<Project> {
      const { name, description = '', status = 'planned', lead = null, targetDate = null, teamIds = [] } = input
      const row = { id: newId(), name, description, status, targetDate, publicSince: null, createdAt: today(), lead, teamIds }
      return create('project', '/projects', row, { needs: teamIds, body: () => toProjectBody({ ...input, teamIds: teamIds.map(copy.real) }) })
    },

    updateProject(id: string, input: Partial<ProjectInput>): Promise<Project> {
      const { teamIds } = input
      return change<Project, Project>({
        about: [id],
        needs: teamIds,
        shows: { effects: [patch('project', id, (_row, { real }) => given({ ...input, teamIds: teamIds?.map(real) }))] },
        request: () => send<Project>('PATCH', `/projects/${segment(copy.real(id))}`, toProjectBody(given({ ...input, teamIds: teamIds?.map(copy.real) }))),
        made: (result) => ({ result }),
      })
    },

    setProjectPublic(id: string, isPublic: boolean): Promise<Project> {
      const at = today()
      return change<Project, Project>({
        about: [id],
        shows: { effects: [patch('project', id, ({ publicSince }) => ({ publicSince: isPublic ? (publicSince ?? at) : null }))] },
        request: () => send<Project>('PUT', `/projects/${segment(copy.real(id))}/public`, { isPublic }),
        made: (result) => ({ result }),
      })
    },

    createTeam(input: { name: string; key: string; isPrivate: boolean }): Promise<Team> {
      const color = TEAM_COLORS[[...copy.all('team')].length % TEAM_COLORS.length]
      const row: Rows['team'] = { ...input, key: input.key.toUpperCase(), id: newId(), icon: 'flag', color, closeOnMerge: false, nextIssueNumber: 1, joined: true, memberIds: [me], createdAt: today() }
      return create('team', '/teams', row, { body: () => input })
    },

    joinTeam: (id: string): Promise<Team> =>
      change<Team, Team>({
        about: [id],
        shows: { effects: [putInTeam(id, me, true)] },
        request: () => send<Team>('POST', `/teams/${segment(copy.real(id))}/join`),
        made: (result) => ({ result }),
      }),

    leaveTeam: (id: string): Promise<Team> =>
      change<Team, Team>({
        about: [id],
        shows: { effects: [putInTeam(id, me, false)] },
        request: () => send<Team>('POST', `/teams/${segment(copy.real(id))}/leave`),
        made: (result) => ({ result }),
      }),

    updateTeam(id: string, input: TeamChanges): Promise<Team> {
      const { confirmPublic: _confirmPublic, ...changes } = input
      return change<Team, Team>({
        about: [id],
        shows: { effects: [patch('team', id, () => changes)] },
        request: () => send<Team>('PATCH', `/teams/${segment(copy.real(id))}`, input),
        made: (result) => ({ result }),
      })
    },

    /** Puts someone in a team, or takes them out. */
    setTeamMember: (id: string, { userId, isMember }: { userId: string; isMember: boolean }) =>
      change<void, void>({
        about: [id],
        shows: { effects: [putInTeam(id, userId, isMember)] },
        request: () => send(isMember ? 'PUT' : 'DELETE', `/teams/${segment(copy.real(id))}/members/${segment(userId)}`),
        made: () => ({ result: undefined }),
      }),

    setMemberRole: ({ id, role }: { id: string; role: 'member' | 'guest' }) =>
      change<void, void>({
        about: [id],
        shows: { effects: [patch('member', id, () => ({ role }))] },
        request: () => send('PATCH', `/members/${segment(id)}`, { role }),
        made: () => ({ result: undefined }),
      }),

    removeMember: (id: string) =>
      change<void, void>({
        about: [id],
        shows: { effects: [effect('member', id, () => undefined)] },
        request: () => send('DELETE', `/members/${segment(id)}`),
        made: () => ({ result: undefined }),
      }),

    createLabel: (name: string): Promise<Named> => create('label', '/labels', { id: newId(), name }, { body: () => ({ name }) }),
    renameLabel: ({ id, name }: Named): Promise<Named> =>
      change<Named, Named>({
        about: [id],
        shows: { effects: [patch('label', id, () => ({ name }))] },
        request: () => send<Named>('PATCH', `/labels/${segment(copy.real(id))}`, { name }),
        made: (result) => ({ result }),
      }),
    /** They go once they are deleted: until then, the dialog that asks for it is there. */
    deleteLabels: (ids: string[]) =>
      change<void, void>({
        about: ids,
        shows: { effects: [] },
        request: () => send('POST', '/labels/delete', { ids: ids.map(copy.real) }),
        made: () => ({ result: undefined, effects: ids.map((id) => effect('label', id, () => undefined)) }),
      }),

    /** Shows once it is saved, as does deleting one: until then, the form for it is there. */
    createStatus: (input: Pick<WorkspaceStatus, 'name' | 'category'>): Promise<WorkspaceStatus> =>
      change<WorkspaceStatus, WorkspaceStatus>({
        about: [STATUSES],
        shows: { effects: [] },
        request: () => send<WorkspaceStatus>('POST', '/statuses', input),
        made: (result) => ({ result, effects: [effect('status', result.id, (known) => known ?? result)] }),
      }),
    renameStatus: ({ id, name }: Pick<WorkspaceStatus, 'id' | 'name'>) => changeStatus(id, { name }, [patch('status', id, () => ({ name }))]),
    /** `position`: its place among the others of the category, counted from 0. */
    moveStatus({ id, category, position }: Omit<WorkspaceStatus, 'name'>) {
      const order = inCategory(category).flatMap((status) => (status.id === id ? [] : status.id))
      order.splice(position, 0, id)
      return changeStatus(id, { category, position }, [
        ...order.map((one, place) => patch('status', one, () => ({ category, position: place }))),
        ...patchIssuesWith(id, { status: category }),
      ])
    },
    deleteStatus: (id: string) =>
      change<void, void>({
        about: [STATUSES],
        shows: { effects: [] },
        request: () => send('DELETE', `/statuses/${segment(id)}`),
        made: () => {
          const next = inCategory(copy.get('status', id)?.category).find((status) => status.id !== id)
          return { result: undefined, effects: [effect('status', id, () => undefined), ...(next ? patchIssuesWith(id, { statusId: next.id }) : [])] }
        },
      }),

    setPreferences: (input: { theme: Theme; importedTheme?: Theme }) =>
      change<void, void>({
        about: [PREFERENCES],
        shows: { effects: [effect('preferences', me, (row) => ({ id: me, importedTheme: null, ...row, ...input }))] },
        request: () => send('PATCH', '/account/preferences', input),
        made: () => ({ result: undefined }),
      }),

    setNotificationRead: ({ id, read }: { id: string; read: boolean }) =>
      changeNotifications([patch('notification', id, () => ({ read }))], 'PATCH', `/notifications/${segment(id)}`, { read }),
    markAllNotificationsRead: () =>
      changeNotifications(
        [...copy.all('notification')].filter(({ read }) => !read).map(({ id }) => patch('notification', id, () => ({ read: true }))),
        'POST',
        '/notifications/read-all',
      ),
    deleteNotification: (id: string) => changeNotifications([effect('notification', id, () => undefined)], 'DELETE', `/notifications/${segment(id)}`),
    deleteNotifications: (scope: 'all' | 'read') =>
      changeNotifications(
        [...copy.all('notification')].filter(({ read }) => scope === 'all' || read).map(({ id }) => effect('notification', id, () => undefined)),
        'DELETE',
        `/notifications?scope=${scope}`,
      ),
  }
}
