/** Calls a provider's API for one integration, through the guarded client in `outbound.ts`. */
import { OutboundError, type OutboundTarget, outboundRequest } from '../outbound.ts'
import type { Provider } from './registry.ts'

/**
 * A provider refused or failed a request. `rejected` means the credentials themselves were
 * turned down; anything else may work again later. The message is safe to show: it never
 * quotes what the provider sent, which can repeat the request.
 */
export class ProviderError extends Error {
  readonly kind: 'rejected' | 'unavailable'
  readonly status: number | null
  /** Set when the provider asked for a pause: nothing should be sent before then. */
  readonly retryAt: Date | null
  /** True when a request may have been carried out although no answer came back. */
  readonly outcomeUnknown: boolean

  constructor(
    kind: ProviderError['kind'],
    message: string,
    status: number | null = null,
    { retryAt = null, outcomeUnknown = false }: { retryAt?: Date | null; outcomeUnknown?: boolean } = {},
  ) {
    super(message)
    this.kind = kind
    this.status = status
    this.retryAt = retryAt
    this.outcomeUnknown = outcomeUnknown
  }

  /** The provider understood and said no. That is about this request, not about the connection. */
  get isAnswer() {
    return this.kind === 'unavailable' && this.retryAt === null && this.status !== null && this.status >= 400 && this.status < 500
  }
}

export interface ProviderResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  /** The parsed JSON body, or null if there is none. */
  data: unknown
  /** The body as it came, when `text` was asked for. */
  text: string
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: Record<string, string | number>
  json?: unknown
  form?: Record<string, string>
  /** Replaces the client's own credentials. Null sends none. */
  authorization?: string | null
  headers?: Record<string, string>
  /** Asks for the body as text, for diffs and files. */
  text?: boolean
  timeoutMs?: number
  /** Asks for about this many bytes of the end of a log, which the host may keep somewhere else. */
  endOfLog?: number
  /** For a POST that only asks a question, as GraphQL does. */
  isRead?: boolean
}

/** The most that is read of a log to get to its end. */
const MAX_LOG_BYTES = 50 * 1024 * 1024

export const isRead = ({ method, isRead: onlyAsks }: RequestOptions) => onlyAsks === true || (method ?? 'GET') === 'GET'

export class ProviderClient {
  readonly provider: Provider
  readonly baseUrl: string
  readonly apiUrl: string
  readonly #target: OutboundTarget
  #authorization: string | null
  readonly #renew: (() => Promise<string>) | null

  constructor(
    provider: Provider,
    integration: { baseUrl: string; allowPrivateNetwork: boolean },
    /** An access token, sent as a bearer token. */
    token: string | null = null,
    /**
     * Gets a new token when the provider turns this one down. The request it was for did nothing, so
     * only that request is sent again. Without it, a 401 is left to the caller.
     */
    renew: (() => Promise<string>) | null = null,
  ) {
    this.provider = provider
    this.baseUrl = integration.baseUrl
    this.apiUrl = provider.apiUrl(integration.baseUrl)
    this.#target = {
      origins: [...new Set([new URL(this.baseUrl).origin, new URL(this.apiUrl).origin])],
      allowPrivateNetwork: integration.allowPrivateNetwork,
    }
    this.#authorization = token === null ? null : `Bearer ${token}`
    this.#renew = renew
  }

  /** Sends a request and returns whatever status comes back. */
  async request(address: string, options: RequestOptions = {}): Promise<ProviderResponse> {
    const used = this.#authorization
    const response = await this.#send(address, options)
    if (response.status !== 401 || !this.#renew || options.authorization !== undefined) return response
    // Another request may have renewed it while this one was on its way.
    if (this.#authorization === used) this.#authorization = `Bearer ${await this.#renew()}`
    return this.#send(address, options)
  }

  async #send(address: string, options: RequestOptions): Promise<ProviderResponse> {
    const url = new URL(address)
    for (const [name, value] of Object.entries(options.query ?? {})) url.searchParams.set(name, String(value))
    const authorization = options.authorization === undefined ? this.#authorization : options.authorization
    const body =
      options.json !== undefined
        ? JSON.stringify(options.json)
        : options.form && new URLSearchParams(options.form).toString()
    try {
      const response = await outboundRequest(url, this.#target, {
        method: options.method,
        headers: {
          Accept: 'application/json',
          ...options.headers,
          ...(authorization === null ? {} : { Authorization: authorization }),
          ...(options.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body,
        timeoutMs: options.timeoutMs,
        ...(options.endOfLog !== undefined && { keepEnd: options.endOfLog, maxBytes: MAX_LOG_BYTES, followElsewhere: true }),
      })
      const text = options.text ? response.body.toString('utf8') : ''
      let data: unknown = null
      try {
        data = JSON.parse(response.body.toString('utf8'))
      } catch {
        // Not JSON, such as an error page from a proxy. The status still says what happened.
      }
      return { status: response.status, headers: response.headers, data, text }
    } catch (error) {
      if (error instanceof OutboundError) {
        const outcomeUnknown = error.mayHaveArrived && !isRead(options)
        throw new ProviderError('unavailable', error.message, null, { outcomeUnknown })
      }
      throw error
    }
  }

  /** Calls the API at a path and expects it to work. Throws `ProviderError` otherwise. */
  async api(path: string, options: RequestOptions = {}): Promise<ProviderResponse> {
    const response = await this.request(`${this.apiUrl}${path}`, options)
    if (response.status >= 200 && response.status < 300) return response
    throw this.failure(response)
  }

  failure({ status, headers }: ProviderResponse) {
    const { name } = this.provider
    if (status === 401) return new ProviderError('rejected', `${name} no longer accepts these credentials.`, status)
    const isLimited = headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined
    if (status === 429 || (status === 403 && isLimited)) {
      return new ProviderError('unavailable', `${name} is limiting requests. Try again later.`, status, { retryAt: pauseUntil(headers) })
    }
    if (status === 403) {
      return new ProviderError('unavailable', `${name} refused the request (403). A permission may be missing.`, status)
    }
    return new ProviderError('unavailable', `${name} answered with an error (${status}).`, status)
  }

  /** The provider answered, but not with what its API promises. */
  unexpected() {
    return new ProviderError('unavailable', `The answer was not what ${this.provider.name} normally sends.`)
  }

  /** An address to link to, if it belongs to this integration's own site. */
  ownUrl(value: unknown) {
    const url = typeof value === 'string' ? URL.parse(value) : null
    return url && url.origin === new URL(this.baseUrl).origin ? url.href : null
  }
}

/** When a provider that is limiting requests may be asked again: between a minute and an hour from now. */
function pauseUntil(headers: ProviderResponse['headers']) {
  const after = Number(headers['retry-after'])
  // GitHub's and GitLab's names for the moment the limit starts again, in seconds since 1970.
  const reset = Number(headers['x-ratelimit-reset'] ?? headers['ratelimit-reset'])
  const now = Date.now()
  const wanted = after > 0 ? now + after * 1000 : reset > 0 ? reset * 1000 : 0
  return new Date(Math.min(Math.max(wanted, now + 60_000), now + 60 * 60_000))
}
