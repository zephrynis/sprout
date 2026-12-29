import { ArrowUpRight01Icon, BotIcon, Delete02Icon, Mail01Icon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { RUN_STATE, minutes } from '@/components/agents/runs'
import agentStyles from '@/components/agents/runs.module.css'
import { StatusGlyph } from '@/components/issues/issue-meta'
import { PullStateIcon } from '@/components/pull-requests/pull-meta'
import { Badge } from '@/components/ui/badge/badge'
import { Icon } from '@/components/ui/lib/icons'
import { type AgentNotification, timeInWords } from '@/lib/api/client'
import { BarButton, PreviewBar } from './preview-parts'
import styles from './issue-preview.module.css'
import { describeRun, describeRunEnd, runTitle } from './notifications'

/** News about an agent's run. Nothing of its log, which takes access to the repository to read. */
export function RunPreview({
  notification,
  onBack,
  onMarkUnread,
  onDelete,
}: {
  notification: AgentNotification
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const { issue, run, time } = notification
  const title = issue?.title ?? runTitle(notification)
  const { label, tone } = RUN_STATE[run.state]
  const reason = describeRunEnd(notification)
  const openRun = (
    <Link to="/runs/$runId" params={{ runId: run.id }} className={styles.openIssue} data-primary="">
      <span>Open run</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </Link>
  )
  return (
    <>
      <PreviewBar
        onBack={onBack}
        actions={
          <>
            <BarButton label="Mark as unread" icon={Mail01Icon} shortcut="toggleRead" onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} shortcut="remove" onClick={onDelete} />
            {openRun}
          </>
        }
      >
        {issue && <StatusGlyph status={issue.status} />}
        <span className={styles.crumbKey}>{run.issueKey}</span>
      </PreviewBar>
      <div className={styles.previewScroll}>
        <article className={styles.previewBody} aria-label={`${run.issueKey}: ${title}`}>
          <section className={styles.eventBlock} aria-label="What happened">
            <div className={styles.event}>
              <span className={`${styles.eventAvatar} ${agentStyles.agentMark}`} aria-hidden="true">
                <Icon icon={BotIcon} size={16} />
              </span>
              <p className={styles.eventText}>
                <span className={styles.eventActor}>Your agent</span> {describeRun(notification)}
                <span className={styles.eventTime}> · {timeInWords(time)}</span>
              </p>
            </div>
            {reason && <p className={styles.quote}>{reason}</p>}
            {run.pullRequest && (
              <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: run.pullRequest.id }} className={styles.change}>
                {run.kind === 'work' && <PullStateIcon state="draft" />}
                <span>
                  {run.kind === 'review' ? 'Pull request' : run.follows === null ? 'Draft pull request' : 'Went on with pull request'} #{run.pullRequest.number}
                </span>
              </Link>
            )}
          </section>
          <section className={styles.issue} aria-label="Run">
            <h2 className={styles.issueTitle}>{title}</h2>
            <dl className={styles.meta}>
              <div className={styles.metaItem}>
                <dt>Run</dt>
                <dd>
                  <Badge tone={tone} size="sm" dot pill>
                    {label}
                  </Badge>
                </dd>
              </div>
              {run.startedAt && run.endedAt && (
                <div className={styles.metaItem}>
                  <dt>Took</dt>
                  <dd>{minutes(run.startedAt, run.endedAt)}</dd>
                </div>
              )}
              {run.repository && (
                <div className={styles.metaItem}>
                  <dt>Repository</dt>
                  <dd>{run.repository}</dd>
                </div>
              )}
            </dl>
            <div className={styles.issueFooter}>{openRun}</div>
          </section>
        </article>
      </div>
    </>
  )
}
