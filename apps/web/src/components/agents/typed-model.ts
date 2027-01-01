/** What someone typed as the model, and the program that was shown when they did. Each has models of its own. */
export interface TypedModel {
  agent: string
  name: string
}

/**
 * The model for the program that is `shown`. The API can suggest another program when it is asked again, without
 * anyone choosing it, and what was typed for the one before must not be sent to it. `preview` can still be about
 * the program before, while another is being read about.
 */
export function modelFor(shown: string, typed: TypedModel | null, preview: { agent: string; model?: string | null }) {
  if (typed?.agent === shown) return typed.name
  return (preview.agent === shown ? preview.model : null) ?? ''
}
