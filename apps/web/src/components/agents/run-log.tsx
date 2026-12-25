import {
  AlertCircleIcon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  BotIcon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  FileEditIcon,
  SquareLock02Icon,
} from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import activityStyles from '@/components/issues/issue-activity.module.css'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Markdown } from '@/components/markdown/markdown'
import { PullStateIcon } from '@/components/pull-requests/pull-meta'
import { Icon } from '@/components/ui/lib/icons'
import { type AgentRun, type RunLog as Log, type RunPush, isActive } from '@/lib/api/agents'
import styles from './runs.module.css'
import { type Entry, doingNow, hasSeveral, pullName, timeOfDay, timelineOf, useNow } from './runs'

const KEPT_FOR = 30 * 24 * 60 * 60_000

function Fold({ summary, failed, children, startsOpen = false }: { summary: ReactNode; failed?: string; children: ReactNode; startsOpen?: boolean }) {
  return (
    <details className={styles.fold} open={startsOpen}>
      <summary>
        <Icon icon={ArrowRight01Icon} size={14} className={styles.chevron} />
        <span className={styles.foldText}>{summary}</span>
        {failed && <span className={styles.failed}>{failed}</span>}
      </summary>
      {children}
    </details>
  )
}

const PUSH_PROBLEM = {
  refused: 'Sprout refused a push',
  failed: 'A push did not go through',
  unknown: 'It is not known whether a push arrived',
}

function Push({ push, isNamed }: { push: RunPush; isNamed: boolean }) {
  const branches = push.branches.map(({ name, commit }, index) => (
    <span key={name}>
      {index > 0 && ', '}
      {commit && push.result === 'done' && (
        <>
          <code>{commit.slice(0, 7)}</code> to{' '}
        </>
      )}
      <code>{name}</code>
    </span>
  ))
  if (push.result === 'done' || push.result === 'started') {
    return (
      <p className={styles.line}>
        {push.result === 'done' ? 'Pushed ' : 'Pushing to '}
        {branches}
        {isNamed && ` in ${push.repository}`}
      </p>
    )
  }
  return (
    <div className={noteStyles.note} data-tone="warning">
      <strong className={styles.noteTitle}>{PUSH_PROBLEM[push.result]}
        {isNamed && ` in ${push.repository}`}
      </strong>
      <span className={styles.anywhere}>{push.reason ?? <>Look at {branches} before you rely on it.</>}</span>
    </div>
  )
}

function Body({ run, entry, startsOpen }: { run: AgentRun; entry: Entry; startsOpen: boolean }) {
  switch (entry.kind) {
    case 'step':
      return <p className={styles.line}>{entry.text}</p>
    case 'message':
      return <Markdown breaks className={styles.message}>{entry.text}</Markdown>
    case 'command':
      return (
        <Fold summary={<code>{entry.command}</code>} failed={entry.exitCode === 0 ? undefined : entry.exitCode === null ? 'Ended early' : `Exit ${entry.exitCode}`} startsOpen={startsOpen}>
          <pre className={styles.output} tabIndex={0} aria-label="Output">
            {entry.output || 'No output.'}
          </pre>
        </Fold>
      )
    case 'files':
      return (
        <Fold summary={`Changed ${entry.total} ${entry.total === 1 ? 'file' : 'files'}${hasSeveral(run) ? ` in ${entry.repository}` : ''}`} startsOpen>
          <ul className={styles.files} tabIndex={0} aria-label="Changed files">
            {entry.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
            {entry.total > entry.files.length && <li>and {entry.total - entry.files.length} more</li>}
          </ul>
        </Fold>
      )
    case 'push':
      return <Push push={entry.push} isNamed={hasSeveral(run)} />
    case 'pull':
      return (
        <p className={styles.line}>
          Opened draft pull request{' '}
          <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: entry.pull.id }} className={noteStyles.link}>
            {pullName(run, entry.repository, entry.pull)}
          </Link>
        </p>
      )
  }
}

function Mark({ entry }: { entry: Entry }) {
  if (entry.kind === 'pull') return <PullStateIcon state={entry.pull.state} />
  const icon =
    entry.kind === 'command'
      ? ComputerTerminal01Icon
      : entry.kind === 'files'
        ? FileEditIcon
        : entry.kind !== 'push'
          ? BotIcon
          : entry.push.result === 'done' || entry.push.result === 'started'
            ? ArrowUp02Icon
            : entry.push.result === 'unknown'
              ? AlertCircleIcon
              : Cancel01Icon
  return <Icon icon={icon} size={14} />
}

/** What the agent said and did. All of it is text from outside: its messages are shown as Markdown without HTML, the rest as text. */
export function RunLog({ run, log }: { run: AgentRun; log: Log }) {
  const now = useNow(false)
  if (log.hidden) {
    return (
      <div className={styles.locked}>
        <Icon icon={SquareLock02Icon} size={18} />
        <div>
          <strong className={styles.noteTitle}>You can’t read this run’s log</strong>
          {log.hidden.message}
          {log.hidden.reason === 'account' && (
            <>
              {' '}
              <Link to="/account/connected-accounts" className={noteStyles.link}>
                Connected accounts
              </Link>
            </>
          )}
        </div>
      </div>
    )
  }
  const entries = timelineOf(run, log)
  const isWorking = isActive(run) && !run.isStopping
  if (run.state === 'queued') {
    return <p className={issueStyles.muted}>Nothing yet. What the agent says and does appears here once it starts.</p>
  }
  const isDeleted = log.events.length === 0 && run.endedAt !== null && now - new Date(run.endedAt).getTime() > KEPT_FOR
  return (
    <>
      {isDeleted && <p className={issueStyles.muted}>What the agent said and did was deleted after 30 days.</p>}
      <ol className={activityStyles.timeline}>
        {entries.map((entry) => (
          <li key={entry.key} className={activityStyles.entry}>
            <span className={activityStyles.entryMark}>
              <span className={activityStyles.entryIcon}>
                <Mark entry={entry} />
              </span>
            </span>
            <div className={styles.entry}>
              <Body run={run} entry={entry} startsOpen={entry.kind === 'command' && entry.exitCode !== 0} />
              <time className={styles.time} dateTime={entry.at}>
                {timeOfDay(entry.at)}
              </time>
            </div>
          </li>
        ))}
        {isWorking && (
          <li className={activityStyles.entry}>
            <span className={activityStyles.entryMark}>
              <span className={styles.pulse} />
            </span>
            <p className={`${styles.line} ${styles.now}`}>{doingNow(run)}</p>
          </li>
        )}
      </ol>
    </>
  )
}
