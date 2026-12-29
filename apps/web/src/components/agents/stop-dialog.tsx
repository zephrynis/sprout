import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { type AgentRun, useStopRun } from '@/lib/api/agents'
import { messageOf } from '@/lib/api/client'
import { useViewer } from '@/lib/session'
import { type StopTarget, isStillAbout } from './runs'
import styles from './runs.module.css'

/**
 * Asking whether to stop the run that is on the page. The question stays about the run and the person it
 * was asked about: it goes away once the page shows another one, or that run has ended.
 */
export function useStopQuestion(run: AgentRun | undefined) {
  const viewer = useViewer()
  const [target, setTarget] = useState<StopTarget | null>(null)
  const isCurrent = target !== null && isStillAbout(target, run, viewer)
  if (target && !isCurrent) setTarget(null)
  return {
    ask: () => run && setTarget({ id: run.id, viewer, isReview: run.kind === 'review' }),
    dialog: {
      target: isCurrent ? target : null,
      // An answer that comes late must not close a question that was asked since.
      onClose: (closed: StopTarget) => setTarget((now) => (now === closed ? null : now)),
    },
  }
}

/** Asks before a run is stopped, because it cannot be resumed. */
export function StopDialog({ target, onClose }: { target: StopTarget | null; onClose: (target: StopTarget) => void }) {
  const stop = useStopRun()
  // It can still be busy with an earlier one, or have failed at that.
  const isAboutThis = target !== null && stop.variables === target
  const close = () => {
    if (!target) return
    onClose(target)
    if (isAboutThis) stop.reset()
  }
  return (
    <ConfirmDialog
      open={target !== null}
      onClose={close}
      title={target?.isReview ? 'Stop this review?' : 'Stop this run?'}
      description={
        target?.isReview
          ? 'Nothing is posted, unless that is already under way.'
          : 'The agent can’t start another push. Stopping can’t interrupt a push that is already under way, so that one may still arrive.'
      }
      error={isAboutThis && stop.isError && messageOf(stop.error, 'It could not be stopped. Try again.')}
      confirmLabel="Stop"
      cancelLabel="Let it work"
      isPending={isAboutThis && stop.isPending}
      onConfirm={() => target && stop.mutate(target, { onSuccess: () => onClose(target) })}
    >
      <p className={styles.may}>
        {target?.isReview
          ? 'It can’t be resumed, but you can ask for another one.'
          : 'What it has pushed stays, for you to use or close. Work it has not pushed is deleted, and a run can’t be resumed.'}
      </p>
    </ConfirmDialog>
  )
}
