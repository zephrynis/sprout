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

  constructor(kind: ProviderError['kind'], message: string, status: number | null = null) {
    super(message)
    this.kind = kind
    this.status = status
  }
}

export interface ProviderResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  /** The parsed JSON body, or null if there is none. */
  data: unknown
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE'
  query?: Record<string, string | number>
  json?: unknown
  form?: Record<string, string>
  /** Replaces the client's own credentials. Null sends none. */
  authorization?: string | null
}

export class ProviderClient {
  readonly provider: Provider
  readonly baseUrl: string
  readonly apiUrl: string
  readonly #target: OutboundTarget
  readonly #authorization: string | null

  constructor(
    provider: Provider,
    integration: { baseUrl: string; allowPrivateNetwork: boolean },
    /** An access token, sent as a bearer token. */
    token: string | null = null,
  ) {
    this.provider = provider
    this.baseUrl = integration.baseUrl
    this.apiUrl = provider.apiUrl(integration.baseUrl)
    this.#target = {
      origins: [...new Set([new URL(this.baseUrl).origin, new URL(this.apiUrl).origin])],
      allowPrivateNetwork: integration.allowPrivateNetwork,
    }
    this.#authorization = token === null ? null : `Bearer ${token}`
  }

  /** Sends a request and returns whatever status comes back. */
  async request(address: string, options: RequestOptions = {}): Promise<ProviderResponse> {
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
          ...(authorization === null ? {} : { Authorization: authorization }),
          ...(options.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body,
      })
      let data: unknown = null
      try {
        data = JSON.parse(response.body.toString('utf8'))
      } catch {
        // Not JSON, such as an error page from a proxy. The status still says what happened.
      }
      return { status: response.status, headers: response.headers, data }
    } catch (error) {
      if (error instanceof OutboundError) throw new ProviderError('unavailable', error.message)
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
    if (status === 429 || (status === 403 && headers['x-ratelimit-remaining'] === '0')) {
      return new ProviderError('unavailable', `${name} is limiting requests. Try again later.`, status)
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
