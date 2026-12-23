/** Acting on merge requests at GitLab, as a person. */
import { z } from 'zod'
import { ApiError } from '../../http.ts'
import type { ActorClient } from '../actor.ts'
import { ProviderError } from '../client.ts'
import type { Abilities, ActingHost, Action, ActionKind, ActionResult } from '../code-host.ts'
import { gone, notYours } from './github-actions.ts'
import { mergeRequest, mergeRequestPath, projectPath } from './gitlab-pulls.ts'
import { parsed } from './github-pulls.ts'

/** GitLab's reasons for not merging. Any other is not a reason to stop someone from trying. */
const BLOCKED: Record<string, string> = {
  checking: 'GitLab is still working out whether it can be merged. Try again in a moment.',
  unchecked: 'GitLab is still working out whether it can be merged. Try again in a moment.',
  preparing: 'GitLab is still preparing it. Try again in a moment.',
  approvals_syncing: 'GitLab is still counting approvals. Try again in a moment.',
  conflict: 'It has conflicts with its target branch.',
  broken_status: 'It cannot be merged into its target branch.',
  need_rebase: 'Its branch has to be rebased first.',
  not_approved: 'It still needs approval.',
  requested_changes: 'A reviewer has asked for changes.',
  discussions_not_resolved: 'Some threads are not resolved yet.',
  ci_must_pass: 'Its pipeline has to pass first.',
  ci_still_running: 'Its pipeline is still running.',
  draft_status: 'It is still a draft.',
}

export const gitlabActions: ActingHost = {
  async abilities(actor, repo, number) {
    const path = mergeRequestPath(repo, number)
    const [pullAnswer, projectAnswer, approvals] = await Promise.all([
      actor.api(path),
      actor.api(projectPath(repo)),
      actor.request(`${actor.apiUrl}${path}/approvals`),
    ])
    const pull = parsed(
      actor,
      mergeRequest.extend({ detailed_merge_status: z.string().nullish(), user: z.object({ can_merge: z.boolean() }).nullish() }),
      pullAnswer.data,
    )
    const access = z.object({ access_level: z.number() }).nullish()
    const project = parsed(
      actor,
      z.object({
        permissions: z.object({ project_access: access, group_access: access }).nullish(),
        merge_method: z.string().nullish(),
        squash_option: z.string().nullish(),
      }),
      projectAnswer.data,
    )
    // Whether it is known what the token may do. GitLab says so when signing in and for its own tokens.
    const scopes = actor.connection.scopes?.split(' ')
    const missing: Abilities['missing'] = scopes && !scopes.includes('api') ? { permissions: ['api'], who: 'you' } : null
    const level = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0)
    const isAuthor = String(pull.author?.id) === actor.account.id
    const isOpen = pull.state === 'opened'
    const mayWrite = level >= 30
    const mayEdit = mayWrite || isAuthor
    const hasApproved = z
      .object({ approved_by: z.array(z.object({ user: z.object({ id: z.number() }) })) })
      .safeParse(approvals.data)
      .data?.approved_by.some(({ user }) => String(user.id) === actor.account.id)

    const can: Abilities['can'] = {}
    const offer = (kinds: ActionKind[], when: boolean, reason: string | null = null) => {
      if (when && !missing) for (const kind of kinds) can[kind] = { reason }
    }
    const status = pull.detailed_merge_status ?? ''
    offer(['comment', 'edit_comment', 'delete_comment', 'review', 'reply'], true)
    offer(['approve'], isOpen && !isAuthor && !hasApproved)
    offer(['request_changes'], isOpen && !isAuthor)
    offer(['resolve', 'request_reviewers', 'labels', 'edit'], mayEdit)
    offer([pull.draft ? 'ready' : 'draft'], isOpen && mayEdit)
    offer(['close'], isOpen && mayEdit)
    offer(['reopen'], pull.state === 'closed' && mayEdit)
    const mayMerge = isOpen && pull.user?.can_merge === true
    offer(['merge'], mayMerge, BLOCKED[status] ?? null)
    offer(['enable_auto_merge'], mayMerge && !pull.merge_when_pipeline_succeeds && ['ci_still_running', 'ci_must_pass', 'not_approved'].includes(status))
    offer(['disable_auto_merge'], mayMerge && Boolean(pull.merge_when_pipeline_succeeds))
    offer(['update_branch'], isOpen && mayWrite && status === 'need_rebase')
    offer(['rerun_checks'], mayWrite)

    const plain = { method: 'merge' as const, title: '', message: '' }
    const squash = { method: 'squash' as const, title: pull.title, message: '' }
    const option = project.squash_option ?? 'default_off'
    return {
      headSha: pull.sha ?? '',
      can,
      elsewhere: [],
      mergeMethods: option === 'always' ? [squash] : option === 'never' ? [plain] : option === 'default_on' ? [squash, plain] : [plain, squash],
      missing,
      stack: null,
      multiLine: false,
    }
  },

  async act(actor, repo, number, action, headSha) {
    const path = mergeRequestPath(repo, number)
    const done = { result: 'done' as const }
    const send = (method: 'POST' | 'PUT' | 'DELETE', address: string, json?: object) => actor.api(`${path}${address}`, { method, json })
    switch (action.kind) {
      case 'comment':
        await send('POST', '/notes', { body: action.body })
        return done
      case 'edit_comment':
      case 'delete_comment': {
        const [, id] = /^\w+:(\d+)$/.exec(action.commentId) ?? []
        if (!id) throw gone(actor)
        const { author } = parsed(actor, z.object({ author: z.object({ id: z.number() }) }), (await actor.api(`${path}/notes/${id}`)).data)
        if (String(author.id) !== actor.account.id) throw notYours()
        await (action.kind === 'delete_comment' ? send('DELETE', `/notes/${id}`) : send('PUT', `/notes/${id}`, { body: action.body }))
        return done
      }
      case 'review':
        return review(actor, path, action, headSha)
      case 'reply':
        await send('POST', `/discussions/${encodeURIComponent(action.threadId)}/notes`, { body: action.body })
        return done
      case 'resolve':
        await send('PUT', `/discussions/${encodeURIComponent(action.threadId)}`, { resolved: action.resolved })
        return done
      case 'request_reviewers': {
        // GitLab only takes the whole list, so start from the one it has now.
        const now = parsed(actor, mergeRequest, (await actor.api(path)).data).reviewers ?? []
        const ids = new Set([...now.map(({ id }) => String(id)), ...action.add.map(({ id }) => id)])
        for (const { id } of action.remove) ids.delete(id)
        await send('PUT', '', { reviewer_ids: ids.size > 0 ? [...ids].map(Number) : [0] })
        return done
      }
      case 'merge':
      case 'enable_auto_merge': {
        const text = [action.title, action.message].filter(Boolean).join('\n\n')
        const isSquash = action.method === 'squash'
        await send('PUT', '/merge', {
          sha: headSha,
          squash: isSquash,
          ...(text ? { [isSquash ? 'squash_commit_message' : 'merge_commit_message']: text } : {}),
          ...(action.kind === 'enable_auto_merge' ? { auto_merge: true } : {}),
        })
        return done
      }
      case 'disable_auto_merge':
        await send('POST', '/cancel_merge_when_pipeline_succeeds')
        return done
      case 'update_branch':
        // It rewrites the branch, and GitLab offers no way to say which commit is expected.
        await send('PUT', '/rebase')
        return { result: 'pending', message: 'GitLab is rebasing the branch.' }
      case 'draft':
      case 'ready': {
        const { title } = parsed(actor, mergeRequest, (await actor.api(path)).data)
        const plain = title.replace(/^\s*(\[draft\]|\(draft\)|draft:)\s*/i, '')
        await send('PUT', '', { title: action.kind === 'draft' ? `Draft: ${plain}` : plain })
        return done
      }
      case 'close':
      case 'reopen':
        await send('PUT', '', { state_event: action.kind })
        return done
      case 'edit':
        await send('PUT', '', { title: action.title, description: action.description })
        return done
      case 'labels':
        await send('PUT', '', { labels: action.labels.join(',') })
        return done
      case 'rerun_checks': {
        const pipelines = parsed(actor, z.array(z.object({ id: z.number(), sha: z.string(), status: z.string() })), (await actor.api(`${path}/pipelines`)).data)
        const failed = pipelines.find(({ sha, status }) => sha === headSha && ['failed', 'canceled'].includes(status))
        if (!failed) throw new ApiError(400, 'refused', 'There is no failed pipeline to run again.')
        await actor.api(`${projectPath(repo)}/pipelines/${failed.id}/retry`, { method: 'POST' })
        return done
      }
    }
  },

  async open(actor, repo, { title, description, source, target, draft }) {
    const { data } = await actor.api(`${projectPath(repo)}/merge_requests`, {
      method: 'POST',
      json: { title: draft ? `Draft: ${title}` : title, description, source_branch: source, target_branch: target },
    })
    return parsed(actor, mergeRequest, data).iid
  },
}

/**
 * GitLab has no single request for a review. Line comments are first saved as drafts, which nobody
 * else sees, and then published together; approving comes last. If that fails the comments stand,
 * and the person is told exactly that.
 */
async function review(actor: ActorClient, path: string, action: Extract<Action, { kind: 'review' }>, headSha: string): Promise<ActionResult> {
  const wantsDrafts = action.comments.length > 0 || action.verdict === 'request_changes'
  if (wantsDrafts) {
    // Publishing sends every draft this person has here, including any they wrote at GitLab and did not mean to send yet.
    const waiting = parsed(actor, z.array(z.unknown()), (await actor.api(`${path}/draft_notes`)).data)
    if (waiting.length > 0) throw new ApiError(409, 'refused', 'You have unsent draft comments on this merge request at GitLab. Submit or delete them there first.')
    const { diff_refs: refs } = parsed(
      actor,
      z.object({ diff_refs: z.object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() }) }),
      (await actor.api(path)).data,
    )
    if (refs.head_sha !== headSha) throw new ProviderError('unavailable', 'It has changed.', 409)
    const drafts: number[] = []
    try {
      for (const comment of action.comments) {
        const { data } = await actor.api(`${path}/draft_notes`, {
          method: 'POST',
          json: {
            note: comment.body,
            position: {
              position_type: 'text', ...refs, old_path: comment.previousPath ?? comment.path, new_path: comment.path,
              ...(comment.oldLine === null ? {} : { old_line: comment.oldLine }),
              ...(comment.newLine === null ? {} : { new_line: comment.newLine }),
            },
          },
        })
        drafts.push(parsed(actor, z.object({ id: z.number() }), data).id)
      }
      await actor.api(`${path}/draft_notes/bulk_publish`, {
        method: 'POST',
        json: { ...(action.body ? { note: action.body } : {}), ...(action.verdict === 'request_changes' ? { reviewer_state: 'requested_changes' } : {}) },
      })
    } catch (error) {
      // Nobody has seen them yet, so take back what was saved rather than leaving half a review behind.
      for (const id of drafts) await actor.request(`${actor.apiUrl}${path}/draft_notes/${id}`, { method: 'DELETE' }).catch(() => {})
      throw error
    }
  } else if (action.body) await actor.api(`${path}/notes`, { method: 'POST', json: { body: action.body } })
  if (action.verdict !== 'approve') return { result: 'done' }

  const approval = await actor.request(`${actor.apiUrl}${path}/approve`, { method: 'POST', json: { sha: headSha } })
  if (approval.status < 300) return { result: 'done' }
  if (!wantsDrafts && !action.body) throw actor.failure(approval)
  return { result: 'partial', message: 'Your comments were published, but GitLab did not accept the approval. It may have changed since you opened it.' }
}
