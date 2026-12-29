/** Answers whether what was typed may be lost, after asking if there is any. */
type Ask = () => Promise<boolean>

let ask: Ask | null = null

/** For a page that keeps unsaved text. Returns what ends it. */
export function askBeforeLeaving(next: Ask) {
  ask = next
  return () => {
    if (ask === next) ask = null
  }
}

/**
 * Whether to go on with what takes the page away without a change of address, such as opening another workspace.
 * Ask before anything is sent: afterwards there is nobody left to save the text as.
 */
export const mayLeave: Ask = async () => (ask ? ask() : true)
