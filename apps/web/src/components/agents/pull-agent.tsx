import { PropertySection } from '@/components/ui/property'
import { type RunPull, isActive } from '@/lib/api/agents'
import { RunLink } from './agent-section'
import styles from './runs.module.css'
import { reasonText } from './runs'
import { SendBack } from './send-back'
import { usePullAgents } from './use-agents'

/** On a pull request that an agent opened: the last run on it, and a way to send an agent back. Absent on all others. */
export function PullAgent({ pull }: { pull: Pick<RunPull, 'id' | 'number' | 'state'> }) {
  const run = usePullAgents(pull.id).data?.run
  if (!run) return null
  return (
    <PropertySection id="pull-agent" title="Agent">
      <div className={styles.section}>
        <RunLink run={run} />
        {run.endReason && !isActive(run) && <p className={styles.reason}>{reasonText(run.endReason)}</p>}
        <div className={styles.row}>
          <SendBack pull={pull} />
        </div>
      </div>
    </PropertySection>
  )
}
