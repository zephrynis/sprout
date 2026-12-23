/** Acting on pull requests at Forgejo, as a person. */
import { z } from 'zod'
import { ApiError } from '../../http.ts'
import type { ActorClient } from '../actor.ts'
import type { Abilities, ActingHost, ActionKind, MergeMethod } from '../code-host.ts'
import { readPages } from '../pages.ts'
import { gone, notYours } from './github-actions.ts'
import { pullRow, readHistory } from './forgejo-pulls.ts'
import { parsed, repoPath, requireSame } from './github-pulls.ts'

/** The first number of the server's version, such as 17. Zero when it will not say. */
export async function majorVersion(actor: ActorClient) {
  const { data } = await actor.request(`${actor.apiUrl}/version`)
  return Number(/^(\d+)\./.exec(z.object({ version: z.string() }).safeParse(data).data?.version ?? '')?.[1] ?? 0)
}

/** No released version can answer in a thread or resolve one through its API, and re-running came with 17. */
const elsewhereIn = (version: number): ActionKind[] => ['reply', 'resolve', ...(version >= 17 ? [] : (['rerun_checks'] as const))]

export const forgejoActions: ActingHost = {
  async abilities(actor, repo, number) {
    const [pullAnswer, repositoryAnswer, version, { autoMerge }] = await Promise.all([
      actor.api(`${repoPath(repo)}/pulls/${number}`),
      actor.api(repoPath(repo)),
      majorVersion(actor),
      readHistory(actor, repo, number),
    ])
    const pull = parsed(actor, pullRow.extend({ merge_base: z.string().nullish() }), pullAnswer.data)
    requireSame(actor, repo, pull.base.repo_id)
    const repository = parsed(
      actor,
      z.object({
        archived: z.boolean().nullish(),
        permissions: z.object({ push: z.boolean() }).nullish(),
        allow_merge_commits: z.boolean().nullish(),
        allow_rebase: z.boolean().nullish(),
        allow_squash_merge: z.boolean().nullish(),
        default_merge_style: z.string().nullish(),
      }),
      repositoryAnswer.data,
    )
    const isAuthor = String(pull.user?.id) === actor.account.id
    const mayWrite = repository.permissions?.push === true
    const mayEdit = mayWrite || isAuthor
    const isOpen = pull.state === 'open'
    const elsewhere = elsewhereIn(version)
    const can: Abilities['can'] = {}
    const offer = (kinds: ActionKind[], when: boolean, reason: string | null = null) => {
      if (when && !repository.archived) for (const kind of kinds) if (!elsewhere.includes(kind)) can[kind] = { reason }
    }
    offer(['comment', 'edit_comment', 'delete_comment', 'review'], true)
    offer(['approve', 'request_changes'], isOpen && !isAuthor)
    offer(['request_reviewers', 'edit'], mayEdit)
    offer(['labels'], mayWrite)
    offer([pull.draft ? 'ready' : 'draft'], isOpen && mayEdit)
    offer(['close'], isOpen && mayEdit)
    offer(['reopen'], !isOpen && !pull.merged && mayEdit)
    const state = pull.draft ? 'It is still a draft.' : pull.mergeable === false ? 'It has conflicts with its target branch, or Forgejo is still checking it.' : null
    offer(['merge'], isOpen && mayWrite, state)
    offer(['enable_auto_merge'], isOpen && mayWrite && !pull.draft && !autoMerge)
    offer(['disable_auto_merge'], isOpen && mayWrite && autoMerge)
    // Its target branch has moved on since it was last brought up to date.
    offer(['update_branch'], isOpen && mayWrite && Boolean(pull.merge_base) && pull.merge_base !== pull.base.sha)
    offer(['rerun_checks'], mayWrite)

    const methods: { method: MergeMethod; on: boolean | null | undefined }[] = [
      { method: 'merge', on: repository.allow_merge_commits },
      { method: 'squash', on: repository.allow_squash_merge },
      { method: 'rebase', on: repository.allow_rebase },
    ]
    const usual = repository.default_merge_style
    return {
      headSha: pull.head.sha,
      can,
      elsewhere: mayEdit ? elsewhere : elsewhere.filter((kind) => kind === 'reply'),
      mergeMethods: methods
        .filter(({ on }) => on)
        .sort((a, b) => Number(b.method === usual) - Number(a.method === usual))
        .map(({ method }) => ({ method, title: method === 'squash' ? `${pull.title} (#${pull.number})` : '', message: '' })),
      missing: null,
      stack: null,
      multiLine: version >= 17,
    }
  },

  async act(actor, repo, number, action, headSha) {
    const path = `${repoPath(repo)}/pulls/${number}`
    const done = { result: 'done' as const }
    const send = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', address: string, json?: object) => actor.api(address, { method, json })
    const people = (list: { name: string }[]) => ({ reviewers: list.map(({ name }) => name) })
    switch (action.kind) {
      case 'comment':
        await send('POST', `${repoPath(repo)}/issues/${number}/comments`, { body: action.body })
        return done
      case 'edit_comment':
      case 'delete_comment': {
        const [, inReview, id] = /^(?:issue|review:(\d+)):(\d+)$/.exec(action.commentId) ?? []
        if (!id) throw gone(actor)
        // Listed under this pull request, which also shows that it belongs here.
        const list = inReview ? `${path}/reviews/${inReview}/comments` : `${repoPath(repo)}/issues/${number}/comments`
        const rows = parsed(actor, z.array(z.object({ id: z.number(), user: z.object({ id: z.number() }).nullish() })), (await actor.api(list)).data)
        const found = rows.find((row) => row.id === Number(id))
        if (!found) throw gone(actor)
        if (String(found.user?.id) !== actor.account.id) throw notYours()
        const address = `${repoPath(repo)}/issues/comments/${id}`
        await (action.kind === 'delete_comment' ? send('DELETE', address) : send('PATCH', address, { body: action.body }))
        return done
      }
      case 'review':
        await send('POST', `${path}/reviews`, {
          commit_id: headSha,
          body: action.body,
          event: { comment: 'COMMENT', approve: 'APPROVED', request_changes: 'REQUEST_CHANGES' }[action.verdict],
          comments: action.comments.map(({ path: file, body, side, line, startLine }) => ({
            path: file,
            body,
            [side === 'old' ? 'old_position' : 'new_position']: startLine ?? line,
            ...(startLine ? { extra_lines_count: line - startLine } : {}),
          })),
        })
        return done
      case 'request_reviewers':
        if (action.add.length > 0) await send('POST', `${path}/requested_reviewers`, people(action.add))
        if (action.remove.length > 0) await send('DELETE', `${path}/requested_reviewers`, people(action.remove))
        return done
      case 'merge':
      case 'enable_auto_merge':
        // `force_merge` skips the repository's rules, and is deliberately never sent.
        await send('POST', `${path}/merge`, {
          Do: action.method,
          head_commit_id: headSha,
          ...(action.title ? { MergeTitleField: action.title } : {}),
          ...(action.message ? { MergeMessageField: action.message } : {}),
          ...(action.kind === 'enable_auto_merge' ? { merge_when_checks_succeed: true } : {}),
        })
        return done
      case 'disable_auto_merge':
        await send('DELETE', `${path}/merge`)
        return done
      case 'update_branch':
        await send('POST', `${path}/update`)
        return done
      case 'draft':
      case 'ready': {
        const { title } = parsed(actor, pullRow, (await actor.api(path)).data)
        const plain = title.replace(/^\s*(wip:|\[wip\])\s*/i, '')
        await send('PATCH', path, { title: action.kind === 'draft' ? `WIP: ${plain}` : plain })
        return done
      }
      case 'close':
      case 'reopen':
        await send('PATCH', path, { state: action.kind === 'close' ? 'closed' : 'open' })
        return done
      case 'edit':
        await send('PATCH', path, { title: action.title, body: action.description })
        return done
      case 'labels': {
        // Older versions only take ids. Names are what people see, so look them up.
        const { items } = await readPages(actor, `${repoPath(repo)}/labels`, { size: ['limit', 50], totalHeader: 'x-total-count', page: z.array(z.object({ id: z.number(), name: z.string() })) })
        const ids = action.labels.map((name) => items.find((label) => label.name === name)?.id)
        if (ids.includes(undefined)) throw new ApiError(400, 'refused', 'One of those labels does not exist in the repository.')
        await send('PUT', `${repoPath(repo)}/issues/${number}/labels`, { labels: ids })
        return done
      }
      case 'rerun_checks': {
        const { data } = await actor.api(`${repoPath(repo)}/actions/runs`, { query: { head_sha: headSha, limit: 50 } })
        const { workflow_runs: runs } = parsed(actor, z.object({ workflow_runs: z.array(z.object({ id: z.number(), status: z.string() })).nullable() }), data)
        const failed = (runs ?? []).filter(({ status }) => ['failure', 'cancelled'].includes(status)).slice(0, 20)
        if (failed.length === 0) throw new ApiError(400, 'refused', 'There are no failed runs to start again.')
        for (const { id } of failed) await send('POST', `${repoPath(repo)}/actions/runs/${id}/rerun`)
        return done
      }
      case 'reply':
      case 'resolve':
        throw new ApiError(400, 'unsupported', 'Forgejo has no way to do this from Sprout.')
    }
  },

  async open(actor, repo, { title, description, source, target, draft }) {
    const { data } = await actor.api(`${repoPath(repo)}/pulls`, {
      method: 'POST',
      json: { title: draft ? `WIP: ${title}` : title, body: description, head: source, base: target },
    })
    return parsed(actor, pullRow, data).number
  },
}
