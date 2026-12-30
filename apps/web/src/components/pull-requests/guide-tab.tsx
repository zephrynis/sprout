import { AiMagicIcon, AlertCircleIcon, File01Icon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ReactNode, useEffect, useRef } from 'react'
import { Markdown } from '@/components/markdown/markdown'
import { Placeholder } from '@/components/page/detail-page'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { Icon } from '@/components/ui/lib/icons'
import { messageOf } from '@/lib/api/client'
import { type Guide, type GuidePage, type PullRequest, guideQuery, useWriteGuide } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { useSession, useViewer } from '@/lib/session'
import styles from './guide-tab.module.css'

/** In place of a guide, where there can be none. */
const PROBLEMS: Record<NonNullable<GuidePage['problem']>, { title: string; owner: string; member: string; link?: { to: '/settings/ai' | '/settings/agents'; label: string } }> = {
  not_connected: {
    title: 'No model is connected',
    owner: 'Connect one, and Sprout can have it write a guide that leads through the changes.',
    member: 'An owner of this workspace can connect one, which then writes a guide that leads through the changes.',
    link: { to: '/settings/ai', label: 'Connect a model' },
  },
  private: {
    title: 'No guides for private repositories',
    owner: 'The code of private repositories is not sent to the model unless you allow it.',
    member: 'The code of private repositories is not sent to a model unless an owner of this workspace allows it.',
    link: { to: '/settings/ai', label: 'Open AI settings' },
  },
  excluded: {
    title: 'No guides for this repository',
    owner: 'Agents are kept out of it, so its code is not sent to a model either.',
    member: 'The owners of this workspace keep agents out of it, so its code is not sent to a model either.',
    link: { to: '/settings/agents', label: 'Open agent settings' },
  },
  empty: { title: 'No changes', owner: 'The two branches do not differ.', member: 'The two branches do not differ.' },
}

const LIMIT = 'This workspace has used up its guides for 24 hours. Owners can change the limit in the AI settings.'

/** An AI-written walk through the changes. Opening this is what has one written. */
export function GuideTab({ pull }: { pull: PullRequest }) {
  const page = useQuery(guideQuery(pull.id))
  const write = useWriteGuide(pull.id)
  const viewer = useViewer()
  const isOwner = useSession()?.role === 'owner'
  const { mutate } = write

  // Once for each time the page is opened. After that, someone has to press the button.
  const hasLooked = useRef(false)
  const { data, isFetchedAfterMount } = page
  useEffect(() => {
    if (!data || !isFetchedAfterMount || hasLooked.current) return
    hasLooked.current = true
    if (data.isDue) mutate({ again: false, viewer })
  }, [data, isFetchedAfterMount, mutate, viewer])

  const writeAgain = () => mutate({ again: true, viewer })

  if (page.isPending) return <Writing label="Loading the guide" />
  if (page.isError && !data) {
    return (
      <State icon={AlertCircleIcon} title="The guide could not be loaded" description={messageOf(page.error, page.error.message)}>
        <Button size="sm" variant="secondary" onClick={() => void page.refetch()}>
          Try again
        </Button>
      </State>
    )
  }
  const { problem, guide, isWriting: isBeingWritten, isLimitReached, failure } = page.data!
  if (problem) {
    const { title, link, ...words } = PROBLEMS[problem]
    return (
      <State icon={problem === 'empty' ? File01Icon : AiMagicIcon} title={title} description={isOwner ? words.owner : words.member}>
        {isOwner && link && <ButtonLink to={link.to}>{link.label}</ButtonLink>}
      </State>
    )
  }

  const isWriting = isBeingWritten || write.isPending
  const problemNow = write.isError ? messageOf(write.error, 'Sprout could not have a guide written. Try again.') : failure
  if (guide) {
    return (
      <Written pull={pull} guide={guide} isWriting={isWriting} canWrite={!isLimitReached} onWrite={writeAgain}>
        {isWriting ? (
          <p className={styles.notice} role="status">
            A new guide is being written. This is the one from before.
          </p>
        ) : problemNow ? (
          <p className={styles.notice} data-tone="error" role="alert">
            A new guide could not be written. {problemNow}
          </p>
        ) : guide.isOutdated ? (
          <p className={styles.notice} role="status">
            The changes are different by now. {isLimitReached ? LIMIT : 'This guide is about an earlier version.'}
          </p>
        ) : null}
      </Written>
    )
  }
  if (isWriting) return <Writing label="Writing a guide" text="A model is reading the changes. This can take a few minutes, and goes on if you leave." />
  if (isLimitReached) return <State icon={AiMagicIcon} title="No more guides for now" description={LIMIT} />
  return (
    <State
      icon={problemNow ? AlertCircleIcon : AiMagicIcon}
      title={problemNow ? 'The guide could not be written' : 'No guide yet'}
      description={problemNow ?? 'A model can write one that leads through the changes.'}
    >
      <Button size="sm" variant="secondary" onClick={writeAgain}>
        {problemNow ? 'Try again' : 'Write a guide'}
      </Button>
    </State>
  )
}

function State({ icon, title, description, children }: { icon: typeof AiMagicIcon; title: string; description: string; children?: ReactNode }) {
  return <EmptyState className={styles.state} icon={<Icon icon={icon} size={20} />} title={title} description={description} action={children || undefined} />
}

function Writing({ label, text }: { label: string; text?: string }) {
  return (
    <div className={styles.scroll} aria-busy="true">
      <div className={styles.page}>
        <p role="status" className={styles.writing}>
          <strong>{label}…</strong> {text}
        </p>
        {['92%', '84%', '60%', '88%', '72%'].map((width) => (
          <Placeholder key={width} width={width} />
        ))}
      </div>
    </div>
  )
}

function Written({ pull, guide, isWriting, canWrite, onWrite, children }: { pull: PullRequest; guide: Guide; isWriting: boolean; canWrite: boolean; onWrite: () => void; children: ReactNode }) {
  return (
    <div className={styles.scroll}>
      <article className={styles.page} aria-label={`Guide to #${pull.number}`}>
        <header className={styles.head}>
          <p className={styles.about}>
            Written by {guide.model} {ago(guide.writtenAt)}, about commit <code>{guide.headSha.slice(0, 7)}</code>. It can be wrong, and what is written in a pull request can mislead it. It is
            not a review and not an approval.
          </p>
          <Button size="sm" variant="secondary" disabled={isWriting || !canWrite} title={canWrite ? undefined : LIMIT} onClick={onWrite}>
            {isWriting ? 'Writing…' : 'Write a new one'}
          </Button>
        </header>
        {children}
        <Markdown links={false} className={styles.summary}>
          {guide.summary}
        </Markdown>
        <ol className={styles.steps}>
          {guide.steps.map((step, index) => (
            <li key={index}>
              <h2>
                <span aria-hidden="true">{index + 1}</span>
                {step.title}
              </h2>
              {step.body && <Markdown links={false}>{step.body}</Markdown>}
              <Files pullRequestId={pull.id} paths={step.files} />
            </li>
          ))}
        </ol>
        <Rest title="The model did not see all of" note="They are generated, too large or not text, or held something that looks like a key." pullRequestId={pull.id} paths={guide.notSeen} />
        <Rest title="The guide does not mention" pullRequestId={pull.id} paths={guide.notMentioned} />
        {guide.truncated && <p className={styles.about}>This changes more files than Sprout can read, so the guide is only about some of them.</p>}
      </article>
    </div>
  )
}

function Files({ pullRequestId, paths }: { pullRequestId: string; paths: string[] }) {
  if (paths.length === 0) return null
  return (
    <ul className={styles.files}>
      {paths.map((path) => (
        <li key={path}>
          <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId }} search={{ tab: 'diff', file: path }} title={`${path} in the diff`}>
            {path}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** What to look at without the help of the guide. */
function Rest({ title, note, pullRequestId, paths }: { title: string; note?: string; pullRequestId: string; paths: string[] }) {
  if (paths.length === 0) return null
  return (
    <details className={styles.rest}>
      <summary>
        {title} {paths.length === 1 ? '1 file' : `${paths.length} files`}
      </summary>
      {note && <p className={styles.about}>{note}</p>}
      <Files pullRequestId={pullRequestId} paths={paths} />
    </details>
  )
}
