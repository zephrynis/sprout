/**
 * What a page does when the host refuses part of a pull request: the queries the screens use, with
 * the real query library and a pretend API. Vite loads them, as it does for the app.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, afterEach, beforeEach, describe, test } from 'node:test'
import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': `${root}src` } },
})
after(() => vite.close())
const { checksQuery, conversationQuery, filesQuery, guideQuery, preloadFiles, preloadPullRequest, refreshPullRequest } = await vite.ssrLoadModule('/src/lib/api/pull-requests.ts')

const ID = 'one'
type Part = 'conversation' | 'files' | 'checks' | 'guide'
type Answer = 'ok' | 'gone' | 'refused' | 'down'
const FAILURES = { gone: [404, 'gone'], refused: [502, 'refused'], down: [502, 'provider_failed'] } as const

let answers: Record<Part, Answer>
let asked: Record<string, number>
let client: QueryClient
let closing: (() => void)[]
const realFetch = globalThis.fetch

beforeEach(() => {
  answers = { conversation: 'ok', files: 'ok', checks: 'ok', guide: 'ok' }
  asked = {}
  closing = []
  client = new QueryClient()
  client.mount()
  globalThis.fetch = async (input) => {
    const part = String(input).split('/').at(-1) as Part
    asked[part] = (asked[part] ?? 0) + 1
    await new Promise((resolve) => setTimeout(resolve, 2))
    const answer = answers[part] ?? 'ok'
    if (answer === 'ok') return Response.json({ part, files: [], comments: [], headSha: 'a' })
    const [status, code] = FAILURES[answer]
    return Response.json({ error: { code, message: 'No.' } }, { status })
  }
})
afterEach(() => {
  for (const close of closing) close()
  client.unmount()
  client.clear()
  globalThis.fetch = realFetch
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
/** Shows a part, as a component does. */
function show(options: any) {
  const observer = new QueryObserver(client, options)
  closing.push(observer.subscribe(() => {}))
  return observer
}
const both = () => ({ files: show(filesQuery(ID)), conversation: show(conversationQuery(ID)) })
/** Everything that asks again by itself: coming back to the window, opening the page or tab, and changes made elsewhere. */
async function comeBack() {
  await client.invalidateQueries({ queryKey: ['pull-requests'], refetchType: 'none' })
  focusManager.setFocused(false)
  focusManager.setFocused(true)
  preloadPullRequest(client, ID, { files: true })
  preloadFiles(client, ID)
  await refreshPullRequest(client, ID)
  both()
  await settle()
}

describe('when the host refuses one part', () => {
  for (const how of ['gone', 'refused'] as const) {
    for (const [refused, other] of [['files', 'conversation'], ['conversation', 'files']] as const) {
      test(`${refused} (${how}): it is asked for once, and ${other} is still shown`, async () => {
        answers[refused] = how
        const shown = both()
        await settle()
        assert.equal(asked[refused], 1)
        assert.ok(asked[other] <= 2, `${other} was asked for ${asked[other]} times`)
        assert.equal(shown[refused].getCurrentResult().status, 'error')
        assert.equal(shown[other].getCurrentResult().status, 'success')

        await comeBack()
        assert.equal(asked[refused], 1, 'asked for again without anyone wanting to')
        assert.equal(shown[other].getCurrentResult().status, 'success')

        // Trying again is one more request, and works once the host allows it.
        await shown[refused].refetch()
        await settle()
        assert.equal(asked[refused], 2)
        assert.equal(shown[refused].getCurrentResult().status, 'error')
        answers[refused] = 'ok'
        await shown[refused].refetch()
        assert.equal(shown[refused].getCurrentResult().status, 'success')
      })
    }
  }

  test('both refused: each is asked for once', async () => {
    Object.assign(answers, { files: 'gone', conversation: 'refused' })
    both()
    await settle()
    await comeBack()
    assert.deepEqual([asked.files, asked.conversation], [1, 1])
  })
})

describe('what was read before a refusal', () => {
  test('is gone, and does not come back when the next attempt fails in another way', async () => {
    const shown = both()
    const checks = show(checksQuery(ID, 'a'))
    const guide = show(guideQuery(ID))
    await settle()
    assert.ok(shown.files.getCurrentResult().data && checks.getCurrentResult().data && guide.getCurrentResult().data)
    Object.assign(answers, { conversation: 'refused', files: 'gone', checks: 'refused', guide: 'refused' })
    await shown.conversation.refetch()
    await settle()
    const nothing = () => {
      for (const one of [shown.conversation, shown.files, checks, guide]) assert.equal(one.getCurrentResult().data, undefined)
    }
    nothing()
    assert.deepEqual([asked.files, asked.checks], [2, 2])
    Object.assign(answers, { conversation: 'down', files: 'down', checks: 'down', guide: 'down' })
    await Promise.all([shown.conversation.refetch(), shown.files.refetch(), checks.refetch(), guide.refetch()])
    nothing()
  })

  test('stays when the host is only out of reach', async () => {
    const { conversation, files } = both()
    await settle()
    answers.conversation = 'down'
    await conversation.refetch()
    assert.ok(conversation.getCurrentResult().data && files.getCurrentResult().data)
    assert.equal(asked.files, 1)
  })
})
