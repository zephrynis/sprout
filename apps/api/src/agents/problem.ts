import { ProviderError } from '../connections/client.ts'

/** Ends the run at once, for a reason that will not go away. The message is for the starter. */
export class RunProblem extends Error {
  /** See `needs` of a run. */
  readonly needs: 'sign_in' | null

  constructor(message: string, needs: RunProblem['needs'] = null) {
    super(message)
    this.needs = needs
  }
}

/** A clear no from the code host will not change by asking again. */
export async function ask<T>(question: Promise<T>): Promise<T> {
  try {
    return await question
  } catch (error) {
    if (error instanceof ProviderError && (error.isAnswer || error.kind === 'rejected')) throw new RunProblem(error.message)
    throw error
  }
}
