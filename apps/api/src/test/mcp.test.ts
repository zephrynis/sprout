import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createClient, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

async function createToken(client: Client, name = 'Test client') {
  const response = await client.post('/tokens', { name })
  assert.equal(response.status, 201)
  return response.body.token as string
}

/** An MCP client holding an API token. Speaks JSON-RPC to the endpoint like a real one would. */
function mcpClient(token: string | null) {
  let nextId = 1
  const rpc = (method: string, params?: unknown) =>
    createClient().request(
      'POST',
      '/mcp',
      { jsonrpc: '2.0', id: nextId++, method, params },
      {
        Accept: 'application/json, text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    )

  return {
    rpc,
    /** Calls a tool and returns its parsed result, or its error text. */
    async call(name: string, args: Record<string, unknown> = {}) {
      const response = await rpc('tools/call', { name, arguments: args })
      assert.equal(response.status, 200)
      const { isError, content } = response.body.result
      const text = content[0].text as string
      return isError ? { error: text, data: null } : { error: null, data: JSON.parse(text) }
    },
  }
}

describe('API tokens', () => {
  test('a token is shown once, works as its owner on the REST API, and stops working when revoked', async () => {
    const { client } = await signUpOwner('Owner', 'Acme')
    const created = await client.post('/tokens', { name: 'Laptop' })
    assert.equal(created.status, 201)
    assert.match(created.body.token, /^sprout_/)

    const listed = await client.get('/tokens')
    assert.equal(listed.body.length, 1)
    assert.equal(listed.body[0].name, 'Laptop')
    assert.equal(listed.body[0].token, undefined)

    const bearer = { Authorization: `Bearer ${created.body.token}` }
    const members = await createClient().request('GET', '/members', undefined, bearer)
    assert.equal(members.status, 200)
    assert.equal(members.body[0].name, 'Owner')

    assert.equal((await client.delete(`/tokens/${created.body.id}`)).status, 204)
    assert.equal((await createClient().request('GET', '/members', undefined, bearer)).status, 401)
  })

  test('a token cannot manage tokens or switch workspace', async () => {
    const { client, session } = await signUpOwner()
    const bearer = { Authorization: `Bearer ${await createToken(client)}` }
    const anonymous = createClient()

    assert.equal((await anonymous.request('GET', '/tokens', undefined, bearer)).status, 403)
    assert.equal((await anonymous.request('POST', '/tokens', { name: 'More' }, bearer)).status, 403)
    const switched = await anonymous.request(
      'POST',
      '/workspaces/switch',
      { workspaceId: session.workspace.id },
      bearer,
    )
    assert.equal(switched.status, 403)
  })

  test("tokens are private to their owner, and die with the owner's membership", async () => {
    const { client: owner } = await signUpOwner()
    const { client: member, session } = await signUpInvited(owner)
    const created = await member.post('/tokens', { name: 'Mine' })

    assert.deepEqual((await owner.get('/tokens')).body, [])
    assert.equal((await owner.delete(`/tokens/${created.body.id}`)).status, 404)

    assert.equal((await owner.delete(`/members/${session.user.id}`)).status, 204)
    const bearer = { Authorization: `Bearer ${created.body.token}` }
    assert.equal((await createClient().request('GET', '/teams', undefined, bearer)).status, 401)
  })
})

describe('MCP endpoint', () => {
  test('requires an API token, and does not accept a session cookie', async () => {
    const { client } = await signUpOwner()
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    const headers = { Accept: 'application/json, text/event-stream' }

    assert.equal((await mcpClient(null).rpc('tools/list')).status, 401)
    assert.equal((await mcpClient('sprout_not-a-real-token').rpc('tools/list')).status, 401)
    assert.equal((await client.request('POST', '/mcp', body, headers)).status, 401)
  })

  test('initializes and lists its tools', async () => {
    const { client } = await signUpOwner('Owner', 'Acme')
    const mcp = mcpClient(await createToken(client))

    const initialized = await mcp.rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    })
    assert.equal(initialized.status, 200)
    assert.equal(initialized.body.result.serverInfo.name, 'sprout')
    assert.match(initialized.body.result.instructions, /Acme/)

    const tools = await mcp.rpc('tools/list')
    assert.deepEqual(
      tools.body.result.tools.map((tool: { name: string }) => tool.name).sort(),
      [
        'add_comment',
        'create_issue',
        'create_label',
        'create_project',
        'create_team',
        'delete_issue',
        'get_agent_run',
        'get_issue',
        'get_pull_request',
        'get_pull_request_diff',
        'get_workspace',
        'list_issues',
        'list_notifications',
        'list_pull_requests',
        'preview_agent_follow_up',
        'preview_agent_review',
        'preview_agent_run',
        'start_agent_run',
        'update_issue',
        'update_project',
      ],
    )
  })

  test('creates, finds, updates and comments on issues using names rather than ids', async () => {
    const { client: owner, email } = await signUpOwner('Olive Owner', 'Acme')
    const { client: member } = await signUpInvited(owner, 'Max Member')
    await createTeam(owner, 'Engineering', 'ENG')
    await owner.post('/projects', { name: 'Launch' })
    const mcp = mcpClient(await createToken(owner))

    const workspace = await mcp.call('get_workspace')
    assert.equal(workspace.data.you.email, email)
    assert.deepEqual(workspace.data.teams, [{ id: 'ENG', name: 'Engineering', joined: true, isPrivate: false }])
    // Every workspace starts with a few labels.
    assert.ok(workspace.data.labels.includes('Bug'))

    const created = await mcp.call('create_issue', {
      team: 'eng',
      title: 'Fix the login page',
      assignee: 'max member',
      labels: ['bug'],
      project: 'Launch',
      deadline: '2030-01-31',
    })
    assert.equal(created.error, null)
    assert.equal(created.data.key, 'ENG-1')
    assert.equal(created.data.assignee, 'Max Member')
    assert.equal(created.data.project, 'Launch')
    assert.equal(created.data.deadline, '2030-01-31')
    assert.deepEqual(created.data.labels, ['Bug'])
    // A short summary, not the whole issue with its timeline.
    assert.equal(created.data.activity, undefined)
    assert.equal(created.data.description, undefined)

    await mcp.call('create_issue', { team: 'ENG', title: 'Write the docs' })

    const assigned = await mcp.call('list_issues', { assignee: 'Max Member' })
    assert.deepEqual(assigned.data.issues.map((issue: { key: string }) => issue.key), ['ENG-1'])
    const unassigned = await mcp.call('list_issues', { assignee: 'none', search: 'docs' })
    assert.deepEqual(unassigned.data.issues.map((issue: { key: string }) => issue.key), ['ENG-2'])

    const updated = await mcp.call('update_issue', { key: 'eng-1', status: 'in_progress', assignee: null })
    assert.equal(updated.data.status, 'in_progress')
    assert.equal(updated.data.assignee, null)
    assert.equal(updated.data.project, 'Launch')
    assert.equal(updated.data.activity, undefined)

    for (const [name, category] of [['In review', 'in_progress'], ['Cancelled', 'done']]) await owner.post('/statuses', { name, category })
    assert.ok((await mcp.call('get_workspace')).data.statuses.some(({ name }: { name: string }) => name === 'In review'))
    const reviewed = await mcp.call('update_issue', { key: 'ENG-1', status: 'in review' })
    assert.deepEqual([reviewed.data.status, reviewed.data.statusName], ['in_progress', 'In review'])
    // It is in that category already.
    assert.equal((await mcp.call('update_issue', { key: 'ENG-1', status: 'in_progress' })).data.statusName, 'In review')
    await mcp.call('update_issue', { key: 'ENG-2', status: 'Cancelled' })
    const withStatus = async (status: string) => (await mcp.call('list_issues', { status })).data.issues.map((issue: { key: string }) => issue.key)
    assert.deepEqual([await withStatus('done'), await withStatus('Done'), await withStatus('cancelled')], [['ENG-2'], [], ['ENG-2']])
    assert.match((await mcp.call('list_issues', { status: 'Nope' })).error!, /No status "Nope"\. Statuses: Backlog, Todo/)

    const commented = await mcp.call('add_comment', { key: 'ENG-1', body: 'On it.' })
    assert.equal(commented.data.key, 'ENG-1')
    const replied = await mcp.call('add_comment', { key: 'ENG-1', body: 'Thanks.', replyTo: commented.data.commentId })
    assert.equal(replied.data.replyTo, commented.data.commentId)
    const comment = (await mcp.call('get_issue', { key: 'ENG-1' })).data.activity.at(-1)
    assert.equal(comment.id, commented.data.commentId)
    assert.equal(comment.body, 'On it.')
    assert.equal(comment.actor.name, 'Olive Owner')
    assert.equal(comment.replies[0].id, replied.data.commentId)

    // The change made over MCP notified the person it affected, like one made in the app.
    const inbox = await member.get('/notifications')
    assert.ok(inbox.body.some((entry: { type: string }) => entry.type === 'assignment'))
  })

  test('creates teams, labels and projects, and files issues into them by name', async () => {
    const { client } = await signUpOwner('Olive Owner', 'Acme')
    const mcp = mcpClient(await createToken(client))

    const team = await mcp.call('create_team', { name: 'Engineering', id: 'eng' })
    assert.deepEqual(team.data, { id: 'ENG', name: 'Engineering', joined: true })
    assert.match((await mcp.call('create_team', { name: 'Again', id: 'ENG' })).error!, /already uses/)
    assert.match((await mcp.call('create_team', { name: 'Bad', id: 'no way' })).error!, /2 to 10 letters/)

    assert.deepEqual((await mcp.call('create_label', { name: 'Release' })).data, { name: 'Release' })
    assert.match((await mcp.call('create_label', { name: 'Release' })).error!, /already exists/)

    const project = await mcp.call('create_project', {
      name: 'Launch',
      description: 'Ship it',
      lead: 'me',
      teams: ['eng'],
      targetDate: '2030-06-30',
    })
    assert.equal(project.error, null)
    assert.deepEqual(project.data, {
      name: 'Launch',
      status: 'planned',
      lead: 'Olive Owner',
      teams: ['ENG'],
      targetDate: '2030-06-30',
      issues: 0,
      done: 0,
    })
    assert.match((await mcp.call('create_project', { name: 'Launch' })).error!, /already exists/)
    assert.match((await mcp.call('create_project', { name: 'X', teams: ['OPS'] })).error!, /No team.*ENG/)

    // The new names are accepted by the issue tools straight away.
    const issue = await mcp.call('create_issue', { team: 'ENG', title: 'Tag it', labels: ['release'], project: 'launch' })
    assert.equal(issue.data.project, 'Launch')
    assert.deepEqual(issue.data.labels, ['Release'])

    const updated = await mcp.call('update_project', {
      project: 'LAUNCH',
      name: 'Launch 1.0',
      status: 'in_progress',
      lead: null,
      targetDate: null,
    })
    assert.deepEqual(updated.data, {
      name: 'Launch 1.0',
      status: 'in_progress',
      lead: null,
      teams: ['ENG'],
      targetDate: null,
      issues: 1,
      done: 0,
    })
    assert.match((await mcp.call('update_project', { project: 'Launch 1.0' })).error!, /Nothing to change/)
    assert.match((await mcp.call('update_project', { project: 'Nope', status: 'completed' })).error!, /No project "Nope"/)

    assert.deepEqual((await mcp.call('delete_issue', { key: 'eng-1' })).data, { deleted: 'ENG-1' })
    assert.match((await mcp.call('get_issue', { key: 'ENG-1' })).error!, /not found/i)
    assert.match((await mcp.call('delete_issue', { key: 'ENG-1' })).error!, /not found/i)
    assert.equal((await mcp.call('list_issues')).data.total, 0)
    const workspace = await mcp.call('get_workspace')
    assert.deepEqual(workspace.data.projects, ['Launch 1.0'])
    assert.ok(workspace.data.labels.includes('Release'))
  })

  test('makes, moves, finds and frees sub-issues', async () => {
    const { client } = await signUpOwner()
    await createTeam(client, 'Engineering', 'ENG')
    const mcp = mcpClient(await createToken(client))
    await mcp.call('create_issue', { team: 'ENG', title: 'Parent' })

    const child = await mcp.call('create_issue', { team: 'ENG', title: 'Child', parent: 'eng-1' })
    assert.equal(child.data.parent, 'ENG-1')
    await mcp.call('create_issue', { team: 'ENG', title: 'Other' })
    assert.equal((await mcp.call('update_issue', { key: 'ENG-3', parent: 'ENG-1', status: 'done' })).data.parent, 'ENG-1')

    const keys = async (args: object) =>
      (await mcp.call('list_issues', { ...args })).data.issues.map((issue: { key: string }) => issue.key)
    assert.deepEqual(await keys({ parent: 'eng-1' }), ['ENG-2', 'ENG-3'])
    assert.deepEqual(await keys({ parent: 'ENG-1', status: 'done' }), ['ENG-3'])
    assert.deepEqual(await keys({ parent: 'none' }), ['ENG-1'])
    const [parent] = (await mcp.call('list_issues', { parent: 'none' })).data.issues
    assert.deepEqual([parent.parent, parent.subIssues, parent.subIssuesDone], [null, 2, 1])

    const full = (await mcp.call('get_issue', { key: 'ENG-1' })).data
    assert.deepEqual(full.subIssues.map((issue: { key: string }) => issue.key), ['ENG-2', 'ENG-3'])
    assert.equal((await mcp.call('get_issue', { key: 'ENG-2' })).data.parent.title, 'Parent')

    // Leaving the parent out does not touch it; null clears it.
    assert.equal((await mcp.call('update_issue', { key: 'ENG-2', title: 'Renamed' })).data.parent, 'ENG-1')
    assert.equal((await mcp.call('update_issue', { key: 'ENG-2', parent: null })).data.parent, null)

    assert.match((await mcp.call('update_issue', { key: 'ENG-2', parent: 'ENG-3' })).error!, /ENG-3 is a sub-issue/)
    assert.match((await mcp.call('create_issue', { team: 'ENG', title: 'x', parent: 'ENG-99' })).error!, /does not exist/)
    assert.match((await mcp.call('list_issues', { parent: 'ENG-99' })).error!, /does not exist/)
    assert.equal((await mcp.call('list_issues')).data.total, 3)
  })

  test('reports mistakes as tool errors that say what is available', async () => {
    const { client } = await signUpOwner()
    await createTeam(client, 'Engineering', 'ENG')
    const mcp = mcpClient(await createToken(client))

    assert.match((await mcp.call('create_issue', { team: 'OPS', title: 'x' })).error!, /No team.*ENG/)
    assert.match((await mcp.call('list_issues', { label: 'Nope' })).error!, /No label "Nope"/)
    assert.match((await mcp.call('get_issue', { key: 'ENG-99' })).error!, /not found/i)
    assert.match((await mcp.call('update_issue', { key: 'ENG-1' })).error!, /Nothing to change/)
    assert.equal((await client.get('/issues')).body.length, 0)
  })

  test('only sees the workspace its token belongs to', async () => {
    const { client: acme } = await signUpOwner('A', 'Acme')
    const { client: other } = await signUpOwner('B', 'Other')
    await createTeam(acme, 'Engineering', 'ENG')
    await acme.post('/issues', { teamId: (await acme.get('/teams')).body[0].id, title: 'Secret' })
    const mcp = mcpClient(await createToken(other))

    assert.equal((await mcp.call('list_issues')).data.total, 0)
    assert.match((await mcp.call('get_issue', { key: 'ENG-1' })).error!, /not found/i)
  })
})
