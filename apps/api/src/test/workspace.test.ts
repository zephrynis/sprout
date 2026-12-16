import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import {
  PASSWORD,
  closeDatabase,
  createClient,
  createTeam,
  signUpInvited,
  signUpOwner,
  uniqueEmail,
} from './helpers.ts'

after(closeDatabase)

describe('invites and members', () => {
  test('an invite link shows its workspace and lets a new account join as a member', async () => {
    const { client: owner, session } = await signUpOwner('Owner', 'Acme')
    const invite = await owner.post('/invites')
    assert.equal(invite.status, 201)

    const preview = await createClient().get(`/auth/invites/${invite.body.token}`)
    assert.deepEqual(preview.body, { workspace: { name: 'Acme' } })

    const { session: joined } = await signUpInvited(owner, 'Newcomer')
    assert.equal(joined.workspace.id, session.workspace.id)
    assert.equal(joined.role, 'member')

    const members = await owner.get('/members')
    assert.deepEqual(
      members.body.map((member: { name: string; role: string }) => [member.name, member.role]),
      [['Newcomer', 'member'], ['Owner', 'owner']],
    )
  })

  test('an existing account can accept an invite and switch between its workspaces', async () => {
    const { client: owner, session: acme } = await signUpOwner('Owner', 'Acme')
    const { client: guest, session: solo } = await signUpOwner('Guest', 'Solo')
    const invite = await owner.post('/invites')

    const accepted = await guest.post('/invites/accept', { token: invite.body.token })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.workspace.id, acme.workspace.id)
    assert.equal(accepted.body.role, 'member')
    // The session now works in the joined workspace.
    assert.equal((await guest.get('/members')).body.length, 2)

    const workspaces = await guest.get('/workspaces')
    assert.deepEqual(workspaces.body.map((workspace: { name: string }) => workspace.name), ['Solo', 'Acme'])

    const back = await guest.post('/workspaces/switch', { workspaceId: solo.workspace.id })
    assert.equal(back.body.role, 'owner')
    assert.equal((await guest.get('/members')).body.length, 1)

    // Accepting again is harmless and does not duplicate the membership.
    await guest.post('/invites/accept', { token: invite.body.token })
    assert.equal((await owner.get('/members')).body.length, 2)
  })

  test('you can only switch to a workspace you belong to', async () => {
    const { session: other } = await signUpOwner('Other', 'Elsewhere')
    const { client } = await signUpOwner()
    assert.equal((await client.post('/workspaces/switch', { workspaceId: other.workspace.id })).status, 404)
  })

  test('revoked and unknown invites do not work', async () => {
    const { client: owner } = await signUpOwner()
    const invite = await owner.post('/invites')
    assert.equal((await owner.get('/invites')).body.length, 1)

    assert.equal((await owner.delete(`/invites/${invite.body.id}`)).status, 204)
    assert.equal((await owner.get('/invites')).body.length, 0)

    const client = createClient()
    assert.equal((await client.get(`/auth/invites/${invite.body.token}`)).status, 404)
    const signUp = await client.post('/auth/sign-up', {
      name: 'Late',
      email: uniqueEmail(),
      password: PASSWORD,
      inviteToken: invite.body.token,
    })
    assert.equal(signUp.status, 400)
    assert.equal(signUp.body.error.code, 'invite_invalid')
    // The failed sign-up must not leave an account behind.
    assert.equal((await client.get('/auth/session')).status, 401)

    const { client: guest } = await signUpOwner('Guest', 'Solo')
    assert.equal((await guest.post('/invites/accept', { token: 'made-up' })).status, 400)
  })

  test('only owners can manage invites and remove people', async () => {
    const { client: owner, session } = await signUpOwner()
    const { client: member, session: memberSession } = await signUpInvited(owner)

    assert.equal((await member.post('/invites')).status, 403)
    assert.equal((await member.get('/invites')).status, 403)
    assert.equal((await member.delete(`/members/${session.user.id}`)).status, 403)
    // Members can still see who is in the workspace.
    assert.equal((await member.get('/members')).status, 200)

    assert.equal((await owner.delete(`/members/${session.user.id}`)).status, 400)
    assert.equal((await owner.delete(`/members/${memberSession.user.id}`)).status, 204)
  })

  test('removing someone ends their access and unassigns their issues', async () => {
    const { client: owner } = await signUpOwner()
    const team = await createTeam(owner)
    const { client: member, session } = await signUpInvited(owner)
    await owner.post('/issues', { teamId: team.id, title: 'Theirs', assigneeId: session.user.id })

    assert.equal((await owner.delete(`/members/${session.user.id}`)).status, 204)
    assert.equal((await member.get('/issues')).status, 401)
    assert.equal((await owner.get('/issues/ENG-1')).body.assignee, null)
    assert.equal((await owner.get('/members')).body.length, 1)
  })
})
