import { ApiError } from '@/lib/api/client'

/** The server's message when it is one meant for the user, otherwise a generic one. */
export const adminMessageOf = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status === 400 ? error.message : fallback
