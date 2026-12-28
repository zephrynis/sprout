import { useQuery } from '@tanstack/react-query'
import { PropertySection } from '@/components/ui/property'
import { type RunPull, isActive, pullAgentsQuery } from '@/lib/api/agents'
import { useViewer } from '@/lib/session'
import { RunLink } from './agent-section'
import styles from './runs.module.css'
import { reasonText } from './runs'
import { SendBack } from './send-back'

/** On a pull request that an agent opened: the last run on it, and a way to send an agent back. Absent on all others. */
export function PullAgent({ pull }: { pull: Pick<RunPull, 'id' | 'number' | 'state'> }) {
  const run = useQuery(pullAgentsQuery(pull.id, useViewer())).data?.run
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
