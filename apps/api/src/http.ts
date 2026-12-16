import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ZodType } from 'zod'

/** Every error response has this shape: `{ error: { code, message } }`. */
export function errorBody(code: string, message: string) {
  return { error: { code, message } }
}

/** Throw to end a request with a JSON error. */
export class ApiError extends HTTPException {
  readonly code: string

  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(status, { message })
    this.code = code
  }
}

export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} not found.`)

/** Validates a JSON body against a schema, answering 400 with the first problem found. */
export function jsonBody<T extends ZodType>(schema: T) {
  return zValidator('json', schema, (result) => {
    if (!result.success) {
      const issue = result.error.issues[0]
      const field = issue.path.join('.')
      throw new ApiError(400, 'invalid_request', field ? `${field}: ${issue.message}` : issue.message)
    }
  })
}
