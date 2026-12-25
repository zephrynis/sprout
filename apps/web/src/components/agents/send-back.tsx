import { PlayIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { type AgentRun, type RunPull, isActive, pullAgentsQuery } from '@/lib/api/agents'
import { useViewer } from '@/lib/session'
import { FollowUpDialog } from './follow-up-dialog'
import styles from './runs.module.css'

/** Sends an agent back to a pull request that one opened. Absent while that is not possible. */
export function SendBack({
  pull,
  label = 'Send agent back',
  onStarted,
}: {
  pull: Pick<RunPull, 'id' | 'number' | 'state'>
  label?: string
  onStarted?: (run: AgentRun) => void
}) {
  const run = useQuery(pullAgentsQuery(pull.id, useViewer())).data?.run
  const [isStarting, setIsStarting] = useState(false)
  const isOpen = pull.state === 'draft' || pull.state === 'open'
  // While one is at it, or somebody has to look at its branches, there is something else to do first.
  const isPossible = isOpen && run && !isActive(run) && !run.hasUnclearPush
  return (
    <>
      {isPossible && (
        <Button size="sm" variant="secondary" className={styles.button} onClick={() => setIsStarting(true)}>
          <Icon icon={PlayIcon} size={16} />
          {label}
        </Button>
      )}
      {/* Stays if the button goes, so that nothing someone is typing gets lost. */}
      <FollowUpDialog pull={pull} open={isStarting} onOpenChange={setIsStarting} onStarted={onStarted} />
    </>
  )
}
