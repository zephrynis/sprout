import type { IssueField } from '@/components/issues/issue-fields'
import { createStore } from '@/lib/store'
import type { Issue } from '@/lib/types'

export type Anchor = Element | { x: number; y: number }

interface Commands {
  /** What the commands are for. Empty for those of the whole app. */
  issues: Issue[]
  /** Goes straight to what this can be set to. */
  field?: IssueField
  /** Opens beside this, with only what can be done to the issues. */
  anchor?: Anchor
  /** Opened with a key, which should not have to wait for a menu to arrive. */
  byKeyboard?: boolean
}

/** What the command menu is open for. Null while it is closed. */
export const commands = createStore<Commands | null>(null)
