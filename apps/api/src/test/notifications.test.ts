import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { type Client, closeDatabase, createTeam, signUpInvited, signUpOwner } from './helpers.ts'

after(closeDatabase)

/** A workspace with an owner, a member and one team. */
async function setUp() {
  const { client: owner, session: ownerSession } = await signUpOwner('Owner')
  const team = await createTeam(owner)
  const { client: member, session: memberSession } = await signUpInvited(owner, 'Member')
  return { owner, member, team, ownerId: ownerSession.user.id, memberId: memberSession.user.id }
}

const inbox = async (client: Client) => (await client.get('/notifications')).body as any[]

describe('notifications', () => {
  test('being assigned an issue notifies you, but not the person who assigned it', async () => {
    const { owner, member, team, memberId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'For you', assigneeId: memberId })

    const [notification] = await inbox(member)
    assert.equal(notification.type, 'assignment')
    assert.equal(notification.read, false)
    assert.equal(notification.actor.name, 'Owner')
    assert.deepEqual(notification.issue, { key: 'ENG-1', title: 'For you', status: 'todo' })
    assert.deepEqual(await inbox(owner), [])
  })

  test('assigning an issue to yourself notifies nobody', async () => {
    const { owner, team, ownerId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'Mine' })
    await owner.patch('/issues/ENG-1', { assigneeId: ownerId })
    assert.deepEqual(await inbox(owner), [])
  })

  test('status changes notify the assignee and the creator', async () => {
    const { owner, member, team, memberId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'Work' })
    await owner.patch('/issues/ENG-1', { assigneeId: memberId })

    await member.patch('/issues/ENG-1', { status: 'done' })
    const [forCreator] = await inbox(owner)
    assert.equal(forCreator.type, 'status')
    assert.equal(forCreator.target, 'Done')
    // The member made the change, so only the earlier assignment is in their inbox.
    assert.deepEqual((await inbox(member)).map((item) => item.type), ['assignment'])
  })

  test('comments notify people involved in the issue, and replies notify the comment author', async () => {
    const { owner, member, team } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'Discuss' })

    const commented = await member.post('/issues/ENG-1/comments', { body: 'A question' })
    const [forCreator] = await inbox(owner)
    assert.equal(forCreator.type, 'comment')
    assert.equal(forCreator.isReply, false)

    await owner.post('/issues/ENG-1/comments', { body: 'An answer', parentId: commented.body.activity.at(-1).id })
    const [forCommenter] = await inbox(member)
    assert.equal(forCommenter.type, 'comment')
    assert.equal(forCommenter.isReply, true)
  })

  test('mentions in a comment notify members once, whoever they are, and not in code or parts of words', async () => {
    const { owner, member, team } = await setUp()
    const { client: other } = await signUpInvited(owner, 'Other')
    const { client: outsider } = await signUpOwner('Outsider', 'Elsewhere')
    const named = `m${Date.now()}`
    await owner.patch('/account', { username: `${named}.o` })
    await member.patch('/account', { username: named })
    await other.patch('/account', { username: `${named}_` })
    await outsider.patch('/account', { username: `${named}.x` })
    await owner.post('/issues', { teamId: team.id, title: 'Discuss' })
    const comment = (body: string, parentId?: string) => owner.post('/issues/ENG-1/comments', { body, parentId })

    for (const body of [`a@${named}.com`, `x@${named}`, `@${named}/types`, `@${named}@example.com`, `\`@${named}\``, `\`\`\`\n@${named}\n\`\`\``, `~~~\n@${named}\n~~~`, `\`\`\`ts\n@${named}`, `https://example.com/@${named}`, `@${named}.x and @${named}.o`]) {
      assert.equal((await comment(body)).status, 201)
    }
    assert.deepEqual([await inbox(member), await inbox(other), await inbox(outsider), await inbox(owner)], [[], [], [], []])

    const commented = await comment(`\`\`\`x\`\`\` and a stray \`\n\nAsk **@${named.toUpperCase()}**, or @${named}. Not \`that\`.`)
    const [mention, ...rest] = await inbox(member)
    assert.deepEqual(rest, [])
    assert.deepEqual([mention.type, mention.eventId, mention.isReply], ['mention', commented.body.activity.at(-1).id, false])
    assert.deepEqual(await inbox(other), [])
    await comment(`- \`\`\`\n  code\n  \`\`\`\r\n\r\n- Don\`t\n- Then @${named}_, it\`s`)
    assert.deepEqual((await inbox(other)).map(({ type }) => type), ['mention'])
    assert.equal((await inbox(member)).length, 1)

    // Someone who follows the conversation gets one entry too.
    const answer = await member.post('/issues/ENG-1/comments', { body: 'Yes?' })
    await comment(`@${named} thanks`, answer.body.activity.at(-1).id)
    assert.deepEqual((await inbox(member)).map(({ type, isReply }) => [type, isReply]), [['mention', true], ['mention', false]])
  })

  test('mentions in a description notify members when they are added', async () => {
    const { owner, member, team, memberId } = await setUp()
    const { client: other } = await signUpInvited(owner, 'Other')
    const named = `d${Date.now()}`
    await owner.patch('/account', { username: `${named}.o` })
    await member.patch('/account', { username: named })
    await other.patch('/account', { username: `${named}-2` })

    const created = await owner.post('/issues', { teamId: team.id, title: 'Plan', description: `With @${named} and @${named}.o` })
    assert.deepEqual(created.body.activity.map(({ type, target }: any) => [type, target]), [['created', null], ['mentioned', `@${named}`]])
    const [mention] = await inbox(member)
    assert.deepEqual([mention.type, mention.eventId, mention.actor.name], ['mention', created.body.activity[1].id, 'Owner'])

    const changed = await owner.patch('/issues/ENG-1', { description: `With @${named} and now @${named}-2.` })
    assert.equal(changed.body.activity.at(-1).target, `@${named}-2`)
    await owner.patch('/issues/ENG-1', { description: `With @${named}-2`, title: 'The plan' })
    assert.equal((await inbox(member)).length, 1)
    // As when a line is cut, saved without it, and pasted again.
    await owner.patch('/issues/ENG-1', { description: `With @${named}-2 and @${named}` })
    assert.equal((await inbox(member)).length, 1)
    assert.deepEqual((await inbox(other)).map(({ type }) => type), ['mention'])

    await owner.post('/issues', { teamId: team.id, title: 'Yours', assigneeId: memberId, description: `For @${named}` })
    assert.deepEqual((await inbox(member)).map(({ type }) => type), ['assignment', 'mention'])
  })

  test('notifications can be marked read and unread, one at a time or all at once', async () => {
    const { owner, member, team, memberId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'One', assigneeId: memberId })
    await owner.post('/issues', { teamId: team.id, title: 'Two', assigneeId: memberId })
    const [first] = await inbox(member)

    assert.equal((await member.patch(`/notifications/${first.id}`, { read: true })).status, 204)
    assert.deepEqual((await inbox(member)).map((item) => item.read), [true, false])
    await member.patch(`/notifications/${first.id}`, { read: false })
    assert.deepEqual((await inbox(member)).map((item) => item.read), [false, false])

    assert.equal((await member.post('/notifications/read-all')).status, 204)
    assert.deepEqual((await inbox(member)).map((item) => item.read), [true, true])
  })

  test('notifications can be deleted singly, by read state, or all together', async () => {
    const { owner, member, team, memberId } = await setUp()
    for (const title of ['One', 'Two', 'Three']) {
      await owner.post('/issues', { teamId: team.id, title, assigneeId: memberId })
    }
    const [newest, middle] = await inbox(member)

    assert.equal((await member.delete(`/notifications/${newest.id}`)).status, 204)
    assert.equal((await inbox(member)).length, 2)

    await member.patch(`/notifications/${middle.id}`, { read: true })
    assert.equal((await member.delete('/notifications?scope=read')).status, 204)
    assert.deepEqual((await inbox(member)).map((item) => item.issue.title), ['One'])

    assert.equal((await member.delete('/notifications?scope=all')).status, 204)
    assert.deepEqual(await inbox(member), [])
    assert.equal((await member.delete('/notifications?scope=everything')).status, 400)
  })

  test('you cannot read or change someone else\'s notifications', async () => {
    const { owner, member, team, memberId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'Private', assigneeId: memberId })
    const [notification] = await inbox(member)

    assert.equal((await owner.patch(`/notifications/${notification.id}`, { read: true })).status, 404)
    assert.equal((await owner.delete(`/notifications/${notification.id}`)).status, 404)
    await owner.delete('/notifications?scope=all')
    assert.equal((await inbox(member)).length, 1)
  })

  test('deleting an issue removes its notifications', async () => {
    const { owner, member, team, memberId } = await setUp()
    await owner.post('/issues', { teamId: team.id, title: 'Gone', assigneeId: memberId })
    await owner.delete('/issues/ENG-1')
    assert.deepEqual(await inbox(member), [])
  })
})
