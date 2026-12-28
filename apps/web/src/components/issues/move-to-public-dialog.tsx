import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import type { Named } from '@/lib/types'
import styles from './issue-page.module.css'

/** Asks before an issue that only the workspace could read becomes readable for everyone. */
export function MoveToPublicDialog({
  issueKey,
  project,
  onCancel,
  onConfirm,
}: {
  issueKey: string
  /** The public project it would move to. Null while nothing is asked. */
  project: Named | null
  onCancel: () => void
  onConfirm: (project: Named) => void
}) {
  return (
    <Dialog open={project !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent
        title={`Make ${issueKey} public?`}
        description={`${project?.name} is public. Anyone on the internet will be able to read this issue, with all of its comments and history.`}
        className={styles.confirm}
      >
        <div className={styles.confirmActions}>
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" data-primary="" onClick={() => project && onConfirm(project)}>
            Move and make public
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
