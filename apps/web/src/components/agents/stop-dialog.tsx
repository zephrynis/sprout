import pageStyles from '@/components/pull-requests/pull-request-page.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Button } from '@/components/ui/button/button'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { useStopRun } from '@/lib/api/agents'
import styles from './runs.module.css'

/** Asks before a run is stopped, because it cannot be resumed. */
export function StopDialog({ runId, open, onOpenChange }: { runId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const stop = useStopRun()
  const close = () => {
    onOpenChange(false)
    stop.reset()
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        title="Stop this run?"
        description="The agent can’t start another push. Stopping can’t interrupt a push that is already under way, so that one may still arrive."
        className={pageStyles.confirm}
      >
        <p className={styles.may}>What it has pushed stays, for you to use or close. Work it has not pushed is deleted, and a run can’t be resumed.</p>
        {stop.isError && (
          <p role="alert" className={styles.reason}>
            {messageOf(stop.error, 'It could not be stopped. Try again.')}
          </p>
        )}
        <div className={`${pageStyles.confirmActions} ${styles.stopActions}`}>
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            Let it work
          </Button>
          <Button type="button" variant="danger" size="sm" disabled={stop.isPending} onClick={() => stop.mutate(runId, { onSuccess: close })}>
            {stop.isPending ? 'Stopping…' : 'Stop'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
