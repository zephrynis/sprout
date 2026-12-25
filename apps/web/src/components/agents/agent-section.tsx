import { BotIcon, PlayIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Badge } from '@/components/ui/badge/badge'
import { Button } from '@/components/ui/button/button'
import { Icon, StopGlyph } from '@/components/ui/lib/icons'
import { PropertySection } from '@/components/ui/property'
import { type AgentRun, isActive, issueAgentsQuery } from '@/lib/api/agents'
import { useViewer } from '@/lib/session'
import { ConnectClaude, useNeedsSignIn } from './connect-claude'
import { RunPullLink } from './run-pull-link'
import styles from './runs.module.css'
import { elapsed, reasonText, stateOf, useNow } from './runs'
import { StartDialog } from './start-dialog'
import { StopDialog, useStopQuestion } from './stop-dialog'

/** What an agent does on an issue: a way to start one, or how it is going. Absent where none could work. */
export function AgentSection({ issueKey }: { issueKey: string }) {
  const agents = useQuery(issueAgentsQuery(issueKey, useViewer())).data
  const [isStarting, setIsStarting] = useState(false)
  if (!agents?.isOn || (agents.repositories.length === 0 && !agents.run)) return null
  const { run, repositories } = agents
  return (
    <PropertySection id="issue-agent" title="Agent">
      {run ? (
        <RunSummary run={run} canStart={repositories.length > 0} onStart={() => setIsStarting(true)} />
      ) : (
        <>
          <p className={issueStyles.muted}>
            {repositories.some(({ canPublish }) => canPublish) ? 'Works on this issue and opens a draft pull request.' : 'Works on this issue in a copy of the code.'}
          </p>
          <StartButton label="Start work" onClick={() => setIsStarting(true)} />
        </>
      )}
      <StartDialog issueKey={issueKey} repositories={repositories} open={isStarting} onOpenChange={setIsStarting} />
    </PropertySection>
  )
}

function StartButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="secondary" className={styles.button} onClick={onClick}>
      <Icon icon={PlayIcon} size={16} />
      {label}
    </Button>
  )
}

/** Whose run it is and how it is going, as a row. */
export function RunLink({ run }: { run: AgentRun }) {
  const now = useNow(isActive(run))
  const { label, tone } = stateOf(run)
  return (
    <Link to="/runs/$runId" params={{ runId: run.id }} className={`${issueStyles.ref} ${styles.runLink}`}>
      <Icon icon={BotIcon} size={16} className={styles.quiet} />
      <span className={issueStyles.refText}>{run.starter ? `${run.starter.name}’s agent` : 'An agent'}</span>
      <span className={styles.runState}>
        <Badge tone={tone} size="sm" dot pill>
          {label}
        </Badge>
        <span className={styles.quiet}>{elapsed(run, now)}</span>
      </span>
    </Link>
  )
}

function RunSummary({ run, canStart, onStart }: { run: AgentRun; canStart: boolean; onStart: () => void }) {
  const stopping = useStopQuestion(run)
  const needsSignIn = useNeedsSignIn(run)
  const active = isActive(run)
  return (
    <div className={styles.section}>
      <RunLink run={run} />
      {run.repositories.flatMap(({ pullRequests }) => pullRequests).map((pull) => (
        <RunPullLink key={pull.id} pull={pull} />
      ))}
      {run.endReason && !active && <p className={styles.reason}>{reasonText(run.endReason)}</p>}
      <div className={styles.row}>
        {active && run.canManage && (
          <Button size="sm" variant="secondary" className={styles.button} disabled={run.isStopping} onClick={stopping.ask}>
            <Icon icon={StopGlyph} size={16} />
            {run.isStopping ? 'Stopping…' : 'Stop'}
          </Button>
        )}
        {needsSignIn ? <ConnectClaude /> : !active && canStart && <StartButton label="Start again" onClick={onStart} />}
      </div>
      <StopDialog {...stopping.dialog} />
    </div>
  )
}
