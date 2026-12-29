/** An issue stays open while its address goes from its id to its key, and while its key turns out to be another one. */
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { openModules } from './sync-helpers.ts'

const modules = await openModules()
after(modules.close)
const { betterAddress, follow, isIssueId, issueAddressIn, showIssue } = await modules.load('../components/issues/opened-issue.ts')

const ID = '3f0a1c52-7f0e-4d0b-9a55-0d6b1f2c3e4d'

test('the address of an issue is read from the path', () => {
  assert.deepEqual(['/issues/ENG-1', `/issues/${ID}`, '/issues/ENG-1/', '/issues', '/issues/', '/projects/ENG-1', '/teams/ENG/issues'].map(issueAddressIn), ['ENG-1', ID, 'ENG-1', '', '', '', ''])
  assert.deepEqual([ID, ID.toUpperCase(), 'ENG-1', ''].map(isIssueId), [true, true, false, false])
})

describe('which issue is open', () => {
  /** Goes through addresses, each with the id of the issue it leads to at that time. */
  const visit = (...steps: [address: string, found: string | undefined, viewer?: string][]) => {
    const opened: any[] = []
    for (const [address, found, viewer = 'ada.team'] of steps) opened.push(follow(opened.at(-1) ?? null, viewer, address, found))
    return opened
  }

  test('is the same when its address goes from the id to the key', () => {
    const [byId, byKey] = visit([ID, ID], ['ENG-4', ID])
    assert.deepEqual([byKey.id, byKey.address, byKey.screen], [ID, 'ENG-4', byId.screen])
  })
  test('is the same when its guessed key now leads to another one, or to none', () => {
    const [guessed, taken, none, real] = visit(['ENG-3', ID], ['ENG-3', 'other'], ['ENG-3', undefined], ['ENG-4', ID])
    assert.equal(taken, guessed)
    assert.equal(none, guessed)
    assert.deepEqual([real.id, real.screen], [ID, guessed.screen])
  })
  test('is another one at any other address, also after the list in between', () => {
    const [first, second, list, again] = visit(['ENG-1', '1'], ['ENG-2', '2'], ['', undefined], ['ENG-2', '2'])
    assert.notEqual(first.screen, second.screen)
    assert.deepEqual([list.id, again.id, again.screen], [undefined, '2', second.screen])
    const [missing, other] = visit(['ENG-8', undefined], ['ENG-9', undefined])
    assert.notEqual(missing.screen, other.screen)
  })
  test('becomes known without a new screen once the copy is there', () => {
    const [before, known] = visit(['ENG-1', undefined], ['ENG-1', '1'])
    assert.deepEqual([before.id, known.id, known.screen], [undefined, '1', before.screen])
  })
  test('is another one in another workspace, even at the same address', () => {
    const [here, there] = visit(['ENG-1', '1'], ['ENG-1', undefined, 'ada.other'])
    assert.equal(there.id, undefined)
    assert.notEqual(there.screen, here.screen)
  })
})

test('the address becomes the key once that is certain, unless someone is leaving', () => {
  const opened = follow(null, 'ada.team', ID, ID)
  const path = `/issues/${ID}`
  assert.equal(betterAddress(opened, path, 'ENG-3', true), null, 'a guess')
  assert.equal(betterAddress(opened, path, 'ENG-4', false), 'ENG-4')
  assert.equal(betterAddress(opened, path, undefined, false), null, 'gone')
  assert.equal(betterAddress(opened, '/projects', 'ENG-4', false), null)
  const byKey = follow(opened, 'ada.team', 'ENG-4', ID)
  assert.equal(betterAddress(byKey, '/issues/ENG-4', 'ENG-4', false), null)
  assert.equal(betterAddress(byKey, '/issues/ENG-4', 'ENG-5', false), 'ENG-5', 'opened by a guess')
  assert.equal(betterAddress(follow(null, 'ada.team', '', undefined), '/issues', undefined, false), null)
})

describe('what the page shows', () => {
  const issue = (more = {}) => ({ id: ID, key: 'ENG-3', title: 'Issue', description: '', activity: [], ...more })
  const calm = { isNew: false, isDeleting: false }

  test('stays the same object until something changes', () => {
    const detail = { issue: issue(), isRead: false }
    const shown = showIssue(null, detail, calm)
    assert.equal(showIssue(shown, detail, calm), shown)
    const read = showIssue(shown, { issue: issue({ description: 'Text' }), isRead: true }, calm)
    assert.deepEqual([shown.isRead, read.isRead, read.issue.description], [false, true, 'Text'])
  })
  test('keeps the text that was read while it is read again, so that fields stay', () => {
    const read = showIssue(null, { issue: issue({ description: 'Text', activity: ['created'] }), isRead: true }, calm)
    const detail = { issue: issue({ key: 'ENG-4', title: 'New' }), isRead: false }
    const again = showIssue(read, detail, calm)
    assert.deepEqual([again.isRead, again.issue], [true, issue({ key: 'ENG-4', title: 'New', description: 'Text', activity: ['created'] })])
    assert.equal(showIssue(again, detail, calm), again)
  })
  test('keeps an issue that was refused, and one that is being deleted here', () => {
    const gone = { issue: null, isRead: false }
    const fresh = showIssue(null, { issue: issue(), isRead: true }, { ...calm, isNew: true })
    assert.equal(showIssue(fresh, gone, calm), fresh)
    const saved = showIssue(fresh, { issue: issue({ key: 'ENG-4' }), isRead: true }, calm)
    assert.equal(showIssue(saved, gone, { ...calm, isDeleting: true }), saved)
    assert.equal(showIssue(saved, gone, calm), null, 'deleted by someone else')
    assert.equal(showIssue(null, { issue: undefined, isRead: false }, calm), null)
  })
})
