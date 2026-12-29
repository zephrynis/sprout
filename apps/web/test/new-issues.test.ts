/** What happens to a new issue between the dialog it was written in and the API. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { openModules, promise, settle } from './sync-helpers.ts'

const modules = await openModules()
after(modules.close)
const { changesTo, createNewIssues } = await modules.load('../components/issues/new-issues.ts')

const soon = () => new Promise((resolve) => setTimeout(resolve, 5))
const written = (id: string, more = {}) => ({ draft: { id, teamId: 'eng', title: `Issue ${id}`, description: 'All of it', labels: [{ id: 'bug', name: 'Bug' }], ...more }, viewer: 'ada.team' })

describe('sending a new issue', () => {
  test('answers as soon as it is shown, and forgets it once it is saved', async () => {
    const issues = createNewIssues()
    const api = promise()
    const sent: unknown[] = []
    const issue = written('a')
    assert.equal(await issues.send(issue, (draft: unknown) => (sent.push(draft), api.kept)), null)
    assert.deepEqual([sent, issues.isBeingCreated('a'), issues.isBeingCreated('b')], [[issue.draft], true, false])
    api.keep({ key: 'ENG-4' })
    await settle()
    assert.deepEqual([issues.isBeingCreated('a'), issues.refused('ada.team')], [false, null])
  })

  test('that is refused keeps all that was typed, with the reason', async () => {
    const issues = createNewIssues()
    const api = promise()
    const issue = written('a')
    await issues.send(issue, () => api.kept)
    let told = 0
    issues.subscribe(() => told++)
    const error = new Error('No such team.')
    api.fail(error)
    await settle()
    assert.deepEqual(issues.refused('ada.team'), { ...issue, error })
    assert.equal(issues.refused('ada.team'), issues.refused('ada.team'), 'the same object, as a hook reads it')
    assert.deepEqual([issues.isBeingCreated('a'), told], [false, 1])
    issues.discard('a')
    assert.equal(issues.refused('ada.team'), null)
  })

  test('without a connection fails while the dialog is still open, which keeps the text itself', async () => {
    const issues = createNewIssues()
    const error = new Error('You are offline.')
    assert.equal(await issues.send(written('a'), async () => Promise.reject(error)), error)
    assert.deepEqual([issues.isBeingCreated('a'), issues.refused('ada.team')], [false, null])
  })

  test('again goes out with the same id, and can be refused again', async () => {
    const issues = createNewIssues()
    const ids: string[] = []
    for (const title of ['First', 'Second']) {
      const api = promise()
      await issues.send(written('a', { title }), ({ id }: { id: string }) => (ids.push(id), api.kept))
      issues.discard('a')
      assert.equal(issues.isBeingCreated('a'), true, 'closing the dialog does not call it off')
      api.fail(new Error('No.'))
      await soon()
      assert.equal(issues.refused('ada.team').draft.title, title)
    }
    assert.deepEqual(ids, ['a', 'a'])
  })

  test('takes along what is changed on its page before it is saved', async () => {
    const issues = createNewIssues()
    const api = promise()
    await issues.send(written('a'), () => api.kept)
    issues.amend('a', { title: 'Better', statusId: 'done' })
    issues.amend('a', { description: 'More' })
    issues.amend('other', { title: 'Not this one' })
    issues.amend('a', { project: null, deadline: '2026-01-01' })
    api.fail(new Error('No.'))
    await settle()
    const { draft } = issues.refused('ada.team')
    assert.deepEqual(draft, { ...written('a').draft, title: 'Better', statusId: 'done', description: 'More', project: null, deadline: '2026-01-01' })
  })

  test('several that are refused are shown one after the other, and only to whoever wrote them', async () => {
    const issues = createNewIssues()
    for (const issue of [written('a'), written('b'), { ...written('c'), viewer: 'ada.other' }]) {
      const api = promise()
      await issues.send(issue, () => api.kept)
      api.fail(new Error('No.'))
      await soon()
    }
    const shown = (viewer: string) => issues.refused(viewer)?.draft.id
    assert.deepEqual([shown('ada.team'), shown('ada.other'), shown('bob.team')], ['a', 'c', undefined])
    issues.discard('a')
    assert.equal(shown('ada.team'), 'b')
  })
})

test('an issue that turns out to be saved already is only changed where the draft differs', () => {
  const saved = { title: 'Issue', description: 'Text', statusId: 'todo', priority: 'none', assignee: { id: 'ada', name: 'Ada' }, project: null, labels: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }
  const same = { teamId: 'eng', title: 'Issue', description: 'Text', statusId: 'todo', priority: 'none', assignee: { id: 'ada', name: 'Ada L.' }, project: null, labels: [...saved.labels].reverse() }
  assert.equal(changesTo(saved, same), null)
  assert.equal(changesTo({ ...saved, description: '', assignee: null, labels: [] }, { teamId: 'eng', title: 'Issue' }), null)
  assert.deepEqual(changesTo(saved, { ...same, title: 'New', assignee: null, labels: [] }), { title: 'New', assignee: null, labels: [] })
  const project = { id: 'p', name: 'P' }
  assert.deepEqual(changesTo(saved, { ...same, project }), { project, confirmPublic: true }, 'the dialog has said that it is public')
})
