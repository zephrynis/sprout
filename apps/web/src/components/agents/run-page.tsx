import { Alert02Icon, CheckmarkCircle02Icon, Clock01Icon, Comment01Icon, GitBranchIcon, PlayIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { type ReactNode, useState } from 'react'
import noteStyles from '@/components/connections/connections.module.css'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { Markdown } from '@/components/markdown/markdown'
import boxStyles from '@/components/pull-requests/merge-box.module.css'
import { CHECKS_LABEL, CheckGlyph, PULL_STATE_LABEL, PullStateIcon } from '@/components/pull-requests/pull-meta'
import pullStyles from '@/components/pull-requests/pull-properties.module.css'
import {
  BackLink,
  BottomActions,
  CrumbSeparator,
  CurrentCrumb,
  DetailFacts,
  DetailHeader,
  DetailLayout,
  DetailLoading,
  DetailPage,
  DetailSection,
  HeaderActions,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { PageNotice } from '@/components/page/page-notice'
import { Badge } from '@/components/ui/badge/badge'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState, InlineError } from '@/components/ui/error-state'
import { Icon, StopGlyph } from '@/components/ui/lib/icons'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import { type AgentRun, type RunLog as Log, type RunPull, type RunReview, isActive, runLogQuery, runProtectionQuery } from '@/lib/api/agents'
import { NotFoundError, messageOf } from '@/lib/api/client'
import { ago } from '@/lib/dates'
import { useSession, useViewer } from '@/lib/session'
import { useIssue } from '@/lib/sync'
import { ConnectAgent, useNeedsSignIn } from './connect-agent'
import { HowToProtect, isWarned } from './protection-note'
import { RunLog } from './run-log'
import { RunPullLink } from './run-pull-link'
import styles from './runs.module.css'
import { AGENT_VERDICT, elapsed, hasSeveral, pullName, followUpOutcome, reasonText, stateOf, summaryOf, useNow } from './runs'
import { SendBack } from './send-back'
import { StartDialog } from './start-dialog'
import { StopDialog, useStopQuestion } from './stop-dialog'
import { UnclearPush } from './unclear-push'
import { useAgentRun, useIssueAgents } from './use-agents'

/** One run of an agent: its state and what to do about it, then everything it said and did. */
export function RunPage({ runId }: { runId: string }) {
  const query = useAgentRun(runId)
  // Asked for together with the run, which it would otherwise wait for. `Run` is what shows it.
  useQuery({ ...runLogQuery(runId, useViewer()), notifyOnChangeProps: [] })
  const run = query.data
  const stopping = useStopQuestion(run)
  const kind = run?.review ? 'Agent review' : 'Agent run'
  const canStop = run !== undefined && isActive(run) && run.canManage
  const stop = canStop && (
    <Button size="sm" variant="secondary" disabled={run.isStopping} onClick={stopping.ask}>
      <Icon icon={StopGlyph} size={16} />
      {run.isStopping ? 'Stopping…' : 'Stop'}
    </Button>
  )
  return (
    <DetailPage title={run ? `${kind} · ${run.review ? `#${run.review.number}` : run.issueKey}` : kind}>
      <DetailHeader
        crumbs={
          <>
            {run?.review?.pullRequest && (
              <>
                <BackLink to="/pull-requests/$pullRequestId" params={{ pullRequestId: run.review.pullRequest.id }} aria-label={`Back to pull request #${run.review.number}`}>
                  #{run.review.number}
                </BackLink>
                <CrumbSeparator />
              </>
            )}
            {run?.issue && (
              <>
                <BackLink to="/issues/$issueKey" params={{ issueKey: run.issue.key }} aria-label={`Back to ${run.issue.key}`}>
                  {run.issue.key}
                </BackLink>
                <CrumbSeparator />
              </>
            )}
            <CurrentCrumb canShrink>{kind}</CurrentCrumb>
          </>
        }
      >
        {stop && <HeaderActions>{stop}</HeaderActions>}
      </DetailHeader>
      {run && query.isError && <PageNotice tone="error">This page could not be brought up to date. Sprout keeps trying.</PageNotice>}
      {run ? (
        <Run key={run.id} run={run} />
      ) : query.isPending ? (
        <DetailLoading label="Loading run" />
      ) : query.error instanceof NotFoundError ? (
        <EmptyState className={detailState} icon={<Icon icon={Search01Icon} size={20} />} title="Run not found" description="It does not exist, or it belongs to another workspace." />
      ) : (
        <ErrorState className={detailState} title="This run could not be loaded" onRetry={() => void query.refetch()} />
      )}
      {stop && <BottomActions>{stop}</BottomActions>}
      <StopDialog {...stopping.dialog} />
    </DetailPage>
  )
}

function Run({ run }: { run: AgentRun }) {
  const log = useQuery(runLogQuery(run.id, useViewer()))
  const session = useSession()
  const issue = useIssue(run.issue?.key ?? '') ?? run.issue
  const { label, tone } = stateOf(run)
  const summary = log.data && !log.data.hidden ? summaryOf(run, log.data) : null
  const isStarter = run.starter !== null && run.starter.id === session?.user.id
  // The box about the unclear push says this one, and what to do about it.
  const warnings = run.warnings.filter((warning) => !run.hasUnclearPush || !warning.startsWith('It is not known whether'))
  return (
    <DetailLayout
      label="Run"
      side={<Side run={run} log={log.data} />}
      head={
        <>
          <h1 className={detailTitle}>{run.review ? `Review of ${run.review.pullRequest?.title ?? `pull request #${run.review.number}`}` : (issue?.title ?? `Work on ${run.issueKey}`)}</h1>
          <DetailFacts>
            <Badge tone={tone} dot pill>
              {label}
            </Badge>
            <span>
              {run.review?.isAutomatic
                ? `Began by itself after a run of ${run.starter?.name ?? 'someone who has left'}`
                : `${run.starter?.name ?? 'Someone who has left'} ${run.review ? 'asked for it' : 'started it'}`}{' '}
              {ago(run.createdAt)}
            </span>
          </DetailFacts>
          {run.review ? <ReviewOutcome run={run} review={run.review} /> : <Outcome run={run} log={log.data} />}
          {warnings.map((warning) => (
            <p key={warning} className={`${noteStyles.note} ${styles.anywhere}`} data-tone="warning">
              {warning}
            </p>
          ))}
          {run.hasUnclearPush && <UnclearPush run={run} />}
          {summary?.kind === 'message' && (
            <div className={styles.summary}>
              <h2>What the agent said at the end</h2>
              <Markdown breaks>{summary.text}</Markdown>
            </div>
          )}
        </>
      }
    >
      <DetailSection
        id="run-activity"
        title="Activity"
        note={
          log.data &&
          !log.data.hidden && (
            <span className={styles.quiet}>
              {isStarter ? 'You' : (run.starter?.name ?? 'Whoever started it')} and workspace owners who can read {hasSeveral(run) ? 'every repository it opened' : 'the repository'} · kept for 30 days
            </span>
          )
        }
      >
        {log.isError && <InlineError className="mb-4" onRetry={() => void log.refetch()}>{messageOf(log.error, 'The log could not be loaded.')}</InlineError>}
        {log.data ? <RunLog run={run} log={log.data} /> : log.isPending && <p className={issueStyles.muted} aria-busy="true">Loading…</p>}
      </DetailSection>
    </DetailLayout>
  )
}

function Line({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li className={boxStyles.line}>
      {mark}
      <span>{children}</span>
    </li>
  )
}

/** The same for a review, which changes nothing and leaves nothing behind but its comments. */
function ReviewOutcome({ run, review }: { run: AgentRun; review: RunReview }) {
  const needsSignIn = useNeedsSignIn(run)
  const { verdict, findings, pullRequest } = review
  let line: ReactNode
  if (run.state === 'queued') {
    line = (
      <Line mark={<Icon icon={Clock01Icon} size={16} className={boxStyles.waiting} />}>
        Waiting for its turn. Only one run at a time works for each person, and only a few on this server. It starts by itself.
      </Line>
    )
  } else if (run.isStopping) {
    line = <Line mark={<Icon icon={StopGlyph} size={16} className={boxStyles.waiting} />}>Stopping. A review that is already being posted may still arrive.</Line>
  } else if (run.state === 'failed' || run.state === 'timed_out') {
    line = <Line mark={<CheckGlyph state="failing" />}>{run.endReason ? reasonText(run.endReason) : 'It could not finish.'}</Line>
  } else if (run.state === 'stopped') {
    line = (
      <Line mark={<Icon icon={StopGlyph} size={16} />}>
        {run.endReason ? `Sprout stopped it. ${reasonText(run.endReason)}` : 'It was stopped before it had finished.'} Nothing was posted.
      </Line>
    )
  } else if (verdict) {
    line = (
      <>
        <Line mark={<Icon icon={verdict === 'no_issues' ? CheckmarkCircle02Icon : Comment01Icon} size={16} />}>
          {AGENT_VERDICT[verdict]}
          {findings ? `, with ${findings} ${findings === 1 ? 'finding' : 'findings'}` : ''}. It is posted as a comment, which neither approves nor blocks.
        </Line>
        {review.isOutdated && <Line mark={<Icon icon={Alert02Icon} size={16} />}>Out of date: something was pushed since.</Line>}
      </>
    )
  } else return null
  return (
    <section className={`${boxStyles.box} ${styles.outcome}`} aria-label="Outcome">
      <ul className={boxStyles.lines}>{line}</ul>
      {!isActive(run) && (needsSignIn || pullRequest) && (
        <div className={boxStyles.buttons}>
          {needsSignIn ? (
            <ConnectAgent agent={run.agent} isPrimary />
          ) : (
            <ButtonLink to="/pull-requests/$pullRequestId" params={{ pullRequestId: pullRequest!.id }} data-primary="" className={styles.button}>
              Open pull request
            </ButtonLink>
          )}
        </div>
      )}
    </section>
  )
}

/** What it comes down to now, and what to do next. */
function Outcome({ run, log }: { run: AgentRun; log: Log | undefined }) {
  const needsSignIn = useNeedsSignIn(run)
  const pulls = run.repositories.flatMap(({ name, pullRequests }) => pullRequests.map((pull) => ({ ...pull, label: pullName(run, name, pull) })))
  const branch = <Icon icon={GitBranchIcon} size={16} />
  // Only the log says whether anything was pushed, and not everyone may read it.
  const pushes = log && !log.hidden ? log.pushes : null
  const mayHaveArrived = pushes?.some(({ result }) => result === 'started' || result === 'unknown')
  const whatStays = run.follows
    ? followUpOutcome(run, pushes)
    : pulls.length > 0
      ? `Its ${pulls.length === 1 ? 'branch' : 'branches'} and ${pulls.length === 1 ? 'pull request' : 'pull requests'} ${pulls.map(({ label }) => label).join(', ')} stay, for you to use or close.`
      : mayHaveArrived
        ? 'A push was under way, and may have arrived. Look at its branch.'
        : pushes?.some(({ result }) => result === 'done')
          ? 'What it had pushed stays, for you to use or delete.'
          : pushes && 'It had not pushed anything.'
  // Why there is no pull request, where there is a reason.
  const refusal = pushes?.at(-1)?.result === 'refused' ? pushes.at(-1)!.reason : null
  const stays = whatStays && <Line mark={branch}>{whatStays}</Line>

  let lines: ReactNode
  let isUnfinished = false
  if (run.state === 'queued') {
    lines = (
      <Line mark={<Icon icon={Clock01Icon} size={16} className={boxStyles.waiting} />}>
        Waiting for its turn. Only one run at a time works for each person and issue, and only a few on this server. It starts by itself.
      </Line>
    )
  } else if (run.isStopping) {
    lines = (
      <Line mark={<Icon icon={StopGlyph} size={16} className={boxStyles.waiting} />}>
        Stopping. It can’t start another push, but one that is already under way can’t be interrupted and may still arrive.
      </Line>
    )
  } else if (run.state === 'failed' || run.state === 'timed_out') {
    isUnfinished = true
    lines = (
      <>
        <Line mark={<CheckGlyph state="failing" />}>{run.endReason ? reasonText(run.endReason) : 'It could not finish.'}</Line>
        {stays}
      </>
    )
  } else if (run.state === 'stopped') {
    isUnfinished = true
    lines = (
      <>
        <Line mark={<Icon icon={StopGlyph} size={16} />}>
          {run.endReason ? `Sprout stopped it. ${reasonText(run.endReason)}` : 'It was stopped before it had finished.'} Work it had not pushed is gone.
        </Line>
        {stays}
      </>
    )
  } else if (run.state === 'done') {
    lines =
      run.follows ? (
        <>
          <Line mark={branch}>{followUpOutcome(run, pushes)}</Line>
          {pulls.map(({ id, checksState }) => checksState !== 'none' && <ChecksLine key={id} state={checksState} />)}
        </>
      ) : pulls.length > 0 ? (
        pulls.map((pull) => (
          <PullLines key={pull.id} pull={pull} name={pull.label} />
        ))
      ) : (
        <Line mark={branch}>
          {run.canPublish
            ? `It finished without opening a pull request.${refusal ? ` Its last push was refused: ${refusal}` : ''}`
            : 'It finished. Agents can’t push or open pull requests here, only in public repositories on github.com, so the changes themselves were deleted.'}
        </Line>
      )
  } else return null

  return (
    <section className={`${boxStyles.box} ${styles.outcome}`} aria-label="Outcome">
      <ul className={boxStyles.lines}>{lines}</ul>
      {run.state === 'done' && pulls.length > 0 && (
        <div className={boxStyles.buttons}>
          <ButtonLink to="/pull-requests/$pullRequestId" params={{ pullRequestId: pulls[0].id }} data-primary="" className={styles.button}>
            Review pull request
          </ButtonLink>
          <SendBackTo pulls={pulls} />
        </div>
      )}
      {isUnfinished &&
        (needsSignIn ? (
          <div className={boxStyles.buttons}>
            <ConnectAgent agent={run.agent} isPrimary />
          </div>
        ) : (
          <>
            {pulls.length > 0 && (
              <div className={boxStyles.buttons}>
                <SendBackTo pulls={pulls} />
              </div>
            )}
            {/* That would open another pull request beside the one this was about. */}
            {run.issue && !run.follows && <StartAgain issueKey={run.issue.key} />}
          </>
        ))}
    </section>
  )
}

function PullLines({ pull, name }: { pull: RunPull; name: string }) {
  return (
    <>
      <Line mark={<PullStateIcon state={pull.state} />}>
        {pull.state === 'draft'
          ? `Opened draft pull request ${name}. Review it, then mark it ready yourself.`
          : `Its pull request ${name} is now ${PULL_STATE_LABEL[pull.state].toLowerCase()}.`}
      </Line>
      {pull.checksState !== 'none' && <ChecksLine state={pull.checksState} />}
    </>
  )
}

const ChecksLine = ({ state }: { state: Exclude<RunPull['checksState'], 'none'> }) => <Line mark={<CheckGlyph state={state} />}>{CHECKS_LABEL[state]}</Line>

/** Goes on with one of a run's pull requests, for whoever presses it and with their own accounts. */
function SendBackTo({ pulls }: { pulls: RunPull[] }) {
  const navigate = useNavigate()
  return pulls.map((pull) => (
    <SendBack
      key={pull.id}
      pull={pull}
      label={pulls.length > 1 ? `Send agent back to #${pull.number}` : undefined}
      onStarted={({ id }) => void navigate({ to: '/runs/$runId', params: { runId: id } })}
    />
  ))
}

/** Another run on the same issue, for whoever presses it and with their own accounts. */
function StartAgain({ issueKey }: { issueKey: string }) {
  const navigate = useNavigate()
  const agents = useIssueAgents(issueKey).data
  const [isStarting, setIsStarting] = useState(false)
  // While another one is at it, that is the one to look at.
  if (!agents?.isOn || agents.repositories.length === 0 || (agents.run && isActive(agents.run))) return null
  return (
    <div className={boxStyles.buttons}>
      <Button size="sm" variant="secondary" className={styles.button} onClick={() => setIsStarting(true)}>
        <Icon icon={PlayIcon} size={16} />
        Start again
      </Button>
      <StartDialog
        issueKey={issueKey}
        repositories={agents.repositories}
        open={isStarting}
        onOpenChange={setIsStarting}
        onStarted={({ id }) => void navigate({ to: '/runs/$runId', params: { runId: id } })}
      />
    </div>
  )
}

function Side({ run, log }: { run: AgentRun; log: Log | undefined }) {
  const active = isActive(run)
  const now = useNow(active)
  const protection = useQuery({ ...runProtectionQuery(run.id, run.repositories.length, useViewer()), enabled: run.canManage && !run.review })
  const branches = log && !log.hidden ? log.branches : []
  // Not said while a push is under way, or nobody knows how one ended.
  const hasPushedNothingTo = ({ id, name }: AgentRun['repositories'][number]) =>
    !run.review &&
    log !== undefined &&
    !log.hidden &&
    branches.every(({ repositoryId }) => repositoryId !== id) &&
    log.pushes.every(({ result, repository }) => result === 'refused' || result === 'failed' || (hasSeveral(run) && repository !== name))
  return (
    <div className={pullStyles.sections}>
      <PropertySection id="run-facts" title="Run">
        <PropertyList className={styles.facts}>
          <Property label="Time">
            {run.startedAt === null ? 'Not started' : active ? `${elapsed(run, now)} of at most ${run.usualMinutes}` : elapsed(run, now)}
          </Property>
          <Property label="Program">{run.agent.title}</Property>
          {run.agent.model && (
            <Property label="Model">
              <span className={styles.anywhere}>{run.agent.model}</span>
            </Property>
          )}
          {run.review && (
            <Property label="Pull request">
              {run.review.pullRequest ? (
                <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: run.review.pullRequest.id }} className={noteStyles.link}>
                  #{run.review.number}
                </Link>
              ) : (
                `#${run.review.number}`
              )}
            </Property>
          )}
          {run.review?.commit && <Property label="Commit">{run.review.commit.slice(0, 7)}</Property>}
          {!run.review && <Property label="Issue">
            {run.issue ? (
              <Link to="/issues/$issueKey" params={{ issueKey: run.issue.key }} className={noteStyles.link}>
                {run.issue.key}
              </Link>
            ) : (
              `${run.issueKey}, deleted`
            )}
          </Property>}
          {run.follows?.runId && (
            <Property label="Goes on from">
              <Link to="/runs/$runId" params={{ runId: run.follows.runId }} className={noteStyles.link}>
                Earlier run
              </Link>
            </Property>
          )}
        </PropertyList>
      </PropertySection>
      {(run.repositories.length > 0 || hasSeveral(run)) && (
        <PropertySection id="run-repository" title={hasSeveral(run) ? 'Repositories' : 'Repository'}>
          {hasSeveral(run) && (
            <p className={issueStyles.muted}>
              Opened {run.repositories.length === 0 ? `none${active ? ' yet' : ''}` : run.repositories.length} of {run.canOpen} it can use.
            </p>
          )}
          {run.repositories.map((repository) => {
            const rules = protection.data?.find(({ repositoryId }) => repositoryId === repository.id)
            return (
              <div key={repository.id} className={styles.section}>
                <ul className={pullStyles.list}>
                  <li className={pullStyles.item}>
                    <span className={pullStyles.text}>{repository.name}</span>
                    <span className={pullStyles.state}>{repository.isPrivate ? 'Private' : 'Public'}</span>
                  </li>
                  {branches
                    .filter(({ repositoryId }) => repositoryId === repository.id)
                    .map(({ name }) => (
                      <li key={name} className={pullStyles.item}>
                        <Icon icon={GitBranchIcon} size={16} className={pullStyles.icon} />
                        <span className={`${pullStyles.text} ${pullStyles.branch}`} title={name}>
                          {name}
                        </span>
                      </li>
                    ))}
                  {repository.pullRequests.map((pull) => (
                    <li key={pull.id}>
                      <RunPullLink pull={pull} />
                    </li>
                  ))}
                  {hasPushedNothingTo(repository) && repository.pullRequests.length === 0 && <li className={issueStyles.muted}>Nothing pushed{active ? ' yet' : ''}.</li>}
                </ul>
                {rules && isWarned(rules.protection) && (
                  <p className={styles.warn}>
                    <Icon icon={Alert02Icon} size={16} />
                    <span>
                      {rules.protection === 'missing' ? `${rules.branch} is not protected.` : `Sprout can’t tell whether ${rules.branch} is protected.`} <HowToProtect />
                    </span>
                  </p>
                )}
              </div>
            )
          })}
        </PropertySection>
      )}
    </div>
  )
}
