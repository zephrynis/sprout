/**
 * Asks a model for text: Anthropic's, or one behind an endpoint that works like OpenAI's. It gets no tools, so all
 * that it can do is answer. Goes through the guarded client in `outbound.ts`, because an owner typed in the address.
 */
import { z } from 'zod'
import { openAiKey } from '../connections/credentials.ts'
import type { aiConnections } from '../db/schema.ts'
import { OutboundError, outboundRequest } from '../outbound.ts'

export type AiConnection = typeof aiConnections.$inferSelect
export type AiProvider = 'anthropic' | 'openai'

/** The model could not be asked, or did not answer. The message is safe to show: it never quotes what was sent back. */
export class ModelError extends Error {}

/** Where Anthropic's own API is. An object, so that tests can put a stand-in there. */
export const anthropic = { baseUrl: 'https://api.anthropic.com', allowPrivateNetwork: false }

/** How long a model may take. Writing one guide is a single answer, which is not streamed. */
export const ANSWER_MS = 4 * 60_000
const TRY_MS = 30_000
const MAX_BYTES = 2 * 1024 * 1024
/** Includes what a model thinks before it answers. */
const MAX_TOKENS = 16_000

export interface Endpoint {
  provider: string
  baseUrl: string
  model: string
  apiKey: string | null
  allowPrivateNetwork: boolean
}

export const endpointOf = (connection: AiConnection): Endpoint => ({ ...connection, apiKey: openAiKey(connection) })

/** As it is stored, or null if it is no address. People paste it with or without the last part. */
export function readBaseUrl(address: string) {
  const url = URL.parse(address.trim())
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
}

const anthropicAnswer = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullish(),
})
const openAiAnswer = z.object({
  choices: z
    .array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }) }))
    .min(1),
})

function failureOf(status: number) {
  if (status === 401 || status === 403) return 'The model provider did not accept the key, or it may not use this model.'
  if (status === 404) return 'The model provider does not know this model, or the address is wrong.'
  if (status === 402 || status === 429) return 'The model provider is limiting requests, or the credit there is used up.'
  if (status === 413) return 'The changes are too long for this model.'
  if (status >= 400 && status < 500) return `The model provider refused the request (${status}). The model may not take this much text.`
  return `The model provider answered with an error (${status}).`
}

interface Question {
  system: string
  text: string
}

async function send({ provider, baseUrl, model, apiKey, allowPrivateNetwork }: Endpoint, { system, text }: Question, maxTokens: number, timeoutMs: number): Promise<unknown> {
  const isAnthropic = provider === 'anthropic'
  const base = isAnthropic ? anthropic : { baseUrl, allowPrivateNetwork }
  const [path, headers, body] = isAnthropic
    ? [
        '/v1/messages',
        { 'x-api-key': apiKey ?? '', 'anthropic-version': '2023-06-01' },
        { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: text }] },
      ]
    : [
        '/chat/completions',
        apiKey === null ? {} : { Authorization: `Bearer ${apiKey}` },
        // Without a limit on the length: servers disagree on what it is called, and some refuse a name they do not know.
        { model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] },
      ]
  const url = `${base.baseUrl}${path}`
  let response
  try {
    response = await outboundRequest(
      url,
      { origins: [new URL(url).origin], allowPrivateNetwork: base.allowPrivateNetwork },
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(headers as Record<string, string>) },
        body: JSON.stringify(body),
        timeoutMs,
        maxBytes: MAX_BYTES,
      },
    )
  } catch (error) {
    if (error instanceof OutboundError) throw new ModelError(`The model could not be asked. ${error.message}`)
    throw error
  }
  if (response.status < 200 || response.status >= 300) throw new ModelError(failureOf(response.status))
  try {
    return JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new ModelError('The answer was not what a model provider normally sends.')
  }
}

function read<T>(shape: z.ZodType<T>, answer: unknown): T {
  const { success, data } = shape.safeParse(answer)
  if (!success) throw new ModelError('The answer was not what a model provider normally sends.')
  return data
}

/** What the model says. Throws `ModelError` if that is not all of it. */
export async function askModel(endpoint: Endpoint, question: Question): Promise<string> {
  const answer = await send(endpoint, question, MAX_TOKENS, ANSWER_MS)
  let said: string
  let end: string | null | undefined
  if (endpoint.provider === 'anthropic') {
    const { content, stop_reason: reason } = read(anthropicAnswer, answer)
    said = content.flatMap(({ type, text }) => (type === 'text' && text ? [text] : [])).join('')
    end = reason
  } else {
    const { finish_reason: reason, message } = read(openAiAnswer, answer).choices[0]
    said = message.content ?? ''
    end = message.refusal ? 'refusal' : reason
  }
  if (end === 'refusal' || end === 'content_filter') throw new ModelError('The model declined to write about these changes.')
  if (end === 'max_tokens' || end === 'length') throw new ModelError('The model ran out of room before it had finished.')
  return said
}

/** Whether it can be asked at all, with the shortest question there is. Throws `ModelError` if not. */
export async function tryModel(endpoint: Endpoint) {
  const answer = await send(endpoint, { system: 'You are being tried out.', text: 'Answer with OK.' }, 16, TRY_MS)
  read<unknown>(endpoint.provider === 'anthropic' ? anthropicAnswer : openAiAnswer, answer)
}
