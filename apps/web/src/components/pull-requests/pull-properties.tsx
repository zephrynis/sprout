import { Cancel01Icon, Copy01Icon, GitBranchIcon, PlusSignIcon, RefreshIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type ComponentProps } from 'react'
import { PullAgent } from '@/components/agents/pull-agent'
import { AgentReviewer, AskAgent } from '@/components/agents/pull-review'
import { StatusGlyph } from '@/components/issues/issue-meta'
import issueStyles from '@/components/issues/issue-properties.module.css'
import { messageOf } from '@/components/settings/form-footer'
import { Avatar } from '@/components/ui/avatar/avatar'
import { Icon } from '@/components/ui/lib/icons'
import { MultiMenu } from '@/components/ui/option-menu'
import { PropertySection } from '@/components/ui/property'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { pullReviewsQuery } from '@/lib/api/agents'
import { type PullRequest, checksQuery, choicesQuery, useLinkIssue } from '@/lib/api/pull-requests'
import { issuesQuery } from '@/lib/api/queries'
import { copyText } from '@/lib/copy-text'
import { useViewer } from '@/lib/session'
import { PickDialog } from './pick-dialog'
import { CHECKS_LABEL, CheckGlyph } from './pull-meta'
import styles from './pull-properties.module.css'
import type { PullActions } from './use-pull'

const REVIEWER_STATE = { pending: 'Waiting', approved: 'Approved', changes_requested: 'Asked for changes', commented: 'Commented' } as const
const CHECKS_SHOWN = 6

function AddButton({ label, ...props }: { label: string } & ComponentProps<'button'>) {
  return (
    <button type="button" {...props} className={styles.add} aria-label={label} title={label}>
      <Icon icon={PlusSignIcon} size={14} />
    </button>
  )
}

function Reviewers({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  const [isChoosing, setIsChoosing] = useState(false)
  const choices = useQuery({ ...choicesQuery(pull.id), enabled: isChoosing })
  const [picked, setPicked] = useState<string[] | null>(null)
  const agents = useQuery(pullReviewsQuery(pull.id, useViewer())).data
  const waiting = pull.reviewers.filter(({ state }) => state === 'pending')
  const people = (choices.data?.reviewers ?? []).filter(({ id }) => id !== pull.author?.id)

  /** Sent once, when the menu closes, rather than with every tick. */
  function onOpenChange(open: boolean) {
    setIsChoosing(open)
    if (open || picked === null) return
    const add = people.filter(({ id }) => picked.includes(id) && !waiting.some((one) => one.id === id))
    const remove = people.filter(({ id }) => !picked.includes(id) && waiting.some((one) => one.id === id))
    setPicked(null)
    if (add.length + remove.length > 0) void actions.run({ kind: 'request_reviewers', add, remove })
  }

  return (
    <PropertySection id="pull-reviewers" title="Reviewers">
      <ul className={styles.list}>
        {pull.reviewers.map((reviewer) => (
          <li key={reviewer.id} className={styles.item}>
            <Avatar name={reviewer.name} size="sm" className={styles.avatar} aria-hidden="true" />
            <span className={styles.text}>{reviewer.name}</span>
            <span className={styles.state} data-state={reviewer.state}>
              {REVIEWER_STATE[reviewer.state]}
            </span>
          </li>
        ))}
        {agents?.run?.review && <AgentReviewer key={agents.run.id} run={agents.run} review={agents.run.review} pull={pull} />}
        {pull.reviewers.length === 0 && !agents?.run && <li className={issueStyles.muted}>Nobody yet.</li>}
      </ul>
      {agents?.canAsk && <AskAgent pull={pull} isAgain={agents.run !== null} />}
      {actions.can('request_reviewers') && (
        <MultiMenu
          label="Ask for a review"
          options={people.map(({ id, name }) => ({
            value: id,
            label: name,
            icon: <Avatar name={name} size="sm" className={styles.optionAvatar} />,
          }))}
          value={picked ?? waiting.map(({ id }) => id)}
          onChange={setPicked}
          onOpenChange={onOpenChange}
          empty={
            choices.isError ? messageOf(choices.error, 'The list could not be loaded.') : choices.isPending ? 'Loading…' : 'Nobody else can review here.'
          }
          align="end"
          trigger={<AddButton label="Ask for a review" disabled={actions.isBusy} />}
        />
      )}
    </PropertySection>
  )
}

// Those that need attention first.
const CHECK_RANK = { failing: 0, pending: 1, passing: 2, skipped: 3 }

function Checks({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  const checks = useQuery(checksQuery(pull.id, pull.headSha))
  const [showsAll, setShowsAll] = useState(false)
  const all = [...(checks.data?.checks ?? [])].sort((a, b) => CHECK_RANK[a.state] - CHECK_RANK[b.state] || a.name.localeCompare(b.name))
  const shown = showsAll ? all : all.slice(0, CHECKS_SHOWN)
  const rerun = actions.can('rerun_checks')
  return (
    <PropertySection id="pull-checks" title="Checks">
      {checks.isPending ? (
        <p className={issueStyles.muted}>Loading…</p>
      ) : checks.isError ? (
        <p className={issueStyles.muted}>They could not be loaded.</p>
      ) : (
        <ul className={styles.list}>
          {shown.map((check, index) => (
            // Two systems can report checks with the same name.
            <li key={`${check.name}-${index}`} className={styles.item}>
              <CheckGlyph state={check.state} />
              {check.url ? (
                <a href={check.url} target="_blank" rel="noopener noreferrer" className={styles.text} title={check.name}>
                  {check.name}
                </a>
              ) : (
                <span className={styles.text} title={check.name}>
                  {check.name}
                </span>
              )}
            </li>
          ))}
          {checks.data.state === 'unknown' ? (
            <li className={issueStyles.muted}>This workspace's connection may not read every check.</li>
          ) : (
            all.length === 0 && <li className={issueStyles.muted}>{CHECKS_LABEL.none}.</li>
          )}
        </ul>
      )}
      {all.length > CHECKS_SHOWN && (
        <button type="button" className={styles.textButton} onClick={() => setShowsAll((value) => !value)}>
          {showsAll ? 'Show fewer' : `Show all ${all.length}`}
        </button>
      )}
      {rerun && all.some(({ state }) => state === 'failing') && (
        <button
          type="button"
          className={styles.textButton}
          title={rerun.reason ?? undefined}
          disabled={actions.isBusy || rerun.reason !== null}
          onClick={() => void actions.run({ kind: 'rerun_checks' })}
        >
          <Icon icon={RefreshIcon} size={14} />
          Run failed checks again
        </button>
      )}
    </PropertySection>
  )
}

function Labels({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  const [isChoosing, setIsChoosing] = useState(false)
  const choices = useQuery({ ...choicesQuery(pull.id), enabled: isChoosing })
  const [picked, setPicked] = useState<string[] | null>(null)
  const known = [...new Set([...(choices.data?.labels ?? []), ...pull.labels])]

  function onOpenChange(open: boolean) {
    setIsChoosing(open)
    if (open || picked === null) return
    const isSame = picked.length === pull.labels.length && picked.every((label) => pull.labels.includes(label))
    setPicked(null)
    if (!isSame) void actions.run({ kind: 'labels', labels: picked })
  }

  return (
    <PropertySection id="pull-labels" title="Labels">
      <div className={styles.labels}>
        {pull.labels.map((label) => (
          <span key={label} className={issueStyles.labelPill}>
            {label}
          </span>
        ))}
        {pull.labels.length === 0 && <span className={issueStyles.muted}>None.</span>}
      </div>
      {actions.can('labels') && (
        <MultiMenu
          label="Labels"
          options={known.map((label) => ({ value: label, label }))}
          value={picked ?? pull.labels}
          onChange={setPicked}
          onOpenChange={onOpenChange}
          empty={
            choices.isError ? messageOf(choices.error, 'The list could not be loaded.') : choices.isPending ? 'Loading…' : 'The repository has no labels.'
          }
          align="end"
          trigger={<AddButton label="Change labels" disabled={actions.isBusy} />}
        />
      )}
    </PropertySection>
  )
}

function Branches({ pull }: { pull: PullRequest }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeout)
  }, [copied])
  return (
    <PropertySection id="pull-branches" title="Branches">
      <ul className={styles.list}>
        <li className={styles.item}>
          <Icon icon={GitBranchIcon} size={16} className={styles.icon} />
          <span className={`${styles.text} ${styles.branch}`} title={pull.sourceBranch}>
            {pull.sourceBranch}
          </span>
          <Tooltip content={copied ? 'Copied' : 'Copy branch name'}>
            <button
              type="button"
              className={styles.small}
              aria-label="Copy branch name"
              onClick={() => void copyText(pull.sourceBranch).then(setCopied)}
            >
              <Icon icon={copied ? Tick02Icon : Copy01Icon} size={14} />
            </button>
          </Tooltip>
        </li>
        <li className={styles.item}>
          <span className={styles.into}>into</span>
          <span className={`${styles.text} ${styles.branch}`} title={pull.targetBranch}>
            {pull.targetBranch}
          </span>
        </li>
      </ul>
    </PropertySection>
  )
}

function Issues({ pull }: { pull: PullRequest }) {
  const [isPicking, setIsPicking] = useState(false)
  const issues = useQuery({ ...issuesQuery(), enabled: isPicking })
  const link = useLinkIssue(pull.id)
  return (
    <PropertySection id="pull-issues" title="Issues">
      <ul className={styles.list}>
        {pull.issues.map((issue) => (
          <li key={issue.key} className={styles.item}>
            <Link to="/issues/$issueKey" params={{ issueKey: issue.key }} className={`${issueStyles.ref} ${styles.issue}`} title={issue.title}>
              <StatusGlyph status={issue.status} />
              <span className={issueStyles.refKey}>{issue.key}</span>
              <span className={issueStyles.refText}>{issue.title}</span>
            </Link>
            <button
              type="button"
              className={styles.small}
              aria-label={`Unlink ${issue.key}`}
              title="Unlink"
              disabled={link.isPending}
              onClick={() => link.mutate({ key: issue.key, linked: false })}
            >
              <Icon icon={Cancel01Icon} size={14} />
            </button>
          </li>
        ))}
        {pull.issues.length === 0 && (
          <li className={issueStyles.muted}>Not linked to any. Mention an issue's key in the title or branch, or link one here.</li>
        )}
      </ul>
      <AddButton label="Link an issue" onClick={() => setIsPicking(true)} />
      <PickDialog
        open={isPicking}
        onClose={() => {
          setIsPicking(false)
          link.reset()
        }}
        title="Link an issue"
        description="It then shows this pull request, and those responsible for it hear when this is merged or closed."
        placeholder="Search issues"
        items={issues.data
          ?.filter((issue) => !pull.issues.some(({ key }) => key === issue.key))
          .reverse()
          .map((issue) => ({ id: issue.key, name: issue.key, title: issue.title, icon: <StatusGlyph status={issue.status} /> }))}
        error={link.isError ? messageOf(link.error, 'It could not be linked. Try again.') : null}
        onPick={(key) => link.mutate({ key, linked: true }, { onSuccess: () => setIsPicking(false) })}
      />
    </PropertySection>
  )
}

/** The column beside a pull request: who reviews it, its checks, and what it belongs to. */
export function PullProperties({ pull, actions }: { pull: PullRequest; actions: PullActions }) {
  return (
    <div className={styles.sections}>
      <Reviewers pull={pull} actions={actions} />
      <Checks pull={pull} actions={actions} />
      <PullAgent pull={pull} />
      <Issues pull={pull} />
      <Labels pull={pull} actions={actions} />
      <Branches pull={pull} />
    </div>
  )
}
