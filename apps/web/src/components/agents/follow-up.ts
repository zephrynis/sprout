/** What an agent is sent back with, put together from what the person chose. */
import type { FollowUpPreview } from '@/lib/api/agents'

/** What the person ticked or unticked themselves. */
export type Choices = Record<string, boolean>

/** Anyone can comment on a public repository, so what outsiders wrote is sent only if someone wants it. */
export const isChosen = ({ id, isOutsider }: FollowUpPreview['parts'][number], choices: Choices) => id === null || (choices[id] ?? !isOutsider)

/** The API puts it together in the same way, and refuses to start if that gives anything else. */
export function whatIsSent({ parts, beforeNote }: Pick<FollowUpPreview, 'parts' | 'beforeNote'>, choices: Choices, note: string) {
  const chosen = parts.filter((part) => isChosen(part, choices))
  const text = chosen.map((part) => part.text).join('\n\n')
  return {
    input: note ? text + beforeNote + note : text,
    leftOut: parts.flatMap((part) => (part.id !== null && !isChosen(part, choices) ? [part.id] : [])),
    /** Otherwise the agent would not know what to do. */
    hasSomethingToDo: note !== '' || chosen.some(({ id }) => id !== null),
  }
}
