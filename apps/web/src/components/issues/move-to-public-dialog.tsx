import { ConfirmDialog } from '@/components/ui/confirm-dialog'

/** Asks before an issue that only the workspace could read becomes readable for everyone. */
export function MoveToPublicDialog({
  what,
  projects,
  onCancel,
  onConfirm,
}: {
  /** What would move there, e.g. "ENG-1". */
  what: string
  /** The names of the public projects it would move to. Null while nothing is asked. */
  projects: string[] | null
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <ConfirmDialog
      isPrimary
      open={projects !== null}
      onClose={onCancel}
      title={`Make ${what} public?`}
      description={`Anyone on the internet can read what is in ${projects?.join(' and ')}. That will include ${what}, with all comments and history.`}
      confirmLabel="Move and make public"
      onConfirm={onConfirm}
    />
  )
}
