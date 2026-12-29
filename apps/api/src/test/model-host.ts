/** Test support: a stand-in for Anthropic's API and for an endpoint like OpenAI's, on this computer. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Asked {
  path: string
  key: string | null
  body: { model: string; max_tokens?: number; system?: string; messages: { role: string; content: string }[] }
}

export const aGuide = (steps: object[] = [{ title: 'Read this', body: 'It changes.', files: ['src/a.ts'] }], summary = 'It does a thing.') =>
  `Let me see.\n<guide>\n${JSON.stringify({ summary, steps })}\n</guide>`

/** Without a key, it refuses whoever sends one. */
export async function startModel(key: string | null = 'sk-test-key') {
  const state = {
    asked: [] as Asked[],
    /** What it says. Trying it out is answered as well. */
    says: aGuide(),
    /** Every request fails with this status while it is set. */
    outage: null as number | null,
    /** Why it stopped, in the words of whichever API is asked. */
    end: null as string | null,
    /** Runs after a question arrives and before it is answered. */
    beforeAnswer: null as (() => Promise<void>) | null,
  }
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const isAnthropic = request.url === '/v1/messages'
    const given = isAnthropic ? request.headers['x-api-key'] : request.headers.authorization?.replace('Bearer ', '')
    const body = JSON.parse(text) as Asked['body']
    state.asked.push({ path: request.url!, key: (given as string) ?? null, body })
    const json = (value: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    await state.beforeAnswer?.()
    // Real ones can repeat the request. Sprout must never pass that on.
    if (state.outage) return json({ error: { message: `SECRET ${given} ${text}` } }, state.outage)
    if ((given ?? null) !== key) return json({ error: { message: `bad key ${given}` } }, 401)
    if (isAnthropic) return json({ content: [{ type: 'thinking', thinking: 'Hm.' }, { type: 'text', text: state.says }], stop_reason: state.end ?? 'end_turn' })
    if (request.url === '/v1/chat/completions') return json({ choices: [{ message: { role: 'assistant', content: state.says }, finish_reason: state.end ?? 'stop' }] })
    return json({}, 404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    key,
    state,
    /** Questions about pull requests, without those that only try it out. */
    questions: () => state.asked.filter(({ body }) => JSON.stringify(body).includes('Write the guide.')),
    stop: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}
