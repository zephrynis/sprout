import { useRouter } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useViewer } from '@/lib/session'
import { useStore } from '@/lib/store'
import { useIssue } from '@/lib/sync'
import { showFailure } from '@/lib/toasts'
import { CreateIssueDialog } from './create-issue-dialog'
import { type RefusedIssue, isWriting, newIssues, useRefusedIssue } from './new-issues'

/**
 * Opens the "New issue" dialog again for an issue that was refused, with all that was typed, wherever the person
 * is by now, or once they are done with the one they are writing. `openedId` is the issue whose page is open. If it is this one, the page stays until that is decided.
 */
export function RefusedIssueDialog({ openedId }: { openedId: string | undefined }) {
  const refused = useRefusedIssue(useViewer())
  const isSaved = Boolean(useIssue(refused?.draft.id ?? ''))
  // It can have been refused as well.
  const parent = useIssue(refused?.draft.parent?.id ?? '')
  const { history } = useRouter()

  // If it turns out to be saved only after the dialog has opened, someone may be typing there.
  const [asked, setAsked] = useState<RefusedIssue | null>(null)
  if (refused && !isSaved && asked !== refused) setAsked(refused)
  const isAsked = refused !== null && asked === refused
  const hasToWait = useStore(isWriting, (value) => value)

  // If it is saved already, only the answer got lost.
  useEffect(() => {
    if (refused && !isAsked) newIssues.discard(refused.draft.id)
    else if (refused && hasToWait) showFailure(`“${refused.draft.title}” could not be created. It opens again when you close this.`)
  }, [refused, isAsked, hasToWait])

  function close() {
    if (!refused) return
    const { draft } = refused
    newIssues.discard(draft.id)
    if (!isSaved && !newIssues.isBeingCreated(draft.id) && openedId === draft.id) history.back()
  }

  return (
    <CreateIssueDialog
      open={isAsked && !hasToWait}
      refused={refused ?? undefined}
      parent={parent ?? undefined}
      onOpenChange={close}
    />
  )
}
