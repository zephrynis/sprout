import { Link } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { rowMotion } from '@/components/ui/row-motion'
import type { ListedPullRequest } from '@/lib/api/pull-requests'
import { ago } from '@/lib/dates'
import { relativeTime } from '@/lib/api/client'
import styles from './pull-list.module.css'
import { CHECKS_LABEL, CheckGlyph, LineCount, PULL_STATE_LABEL, PullStateIcon, REVIEW_LABEL } from './pull-meta'

function Row({ pull }: { pull: ListedPullRequest }) {
  const isOpen = pull.state === 'open' || pull.state === 'draft'
  const review = pull.reviewState === 'none' ? null : REVIEW_LABEL[pull.reviewState]
  return (
    <motion.li {...rowMotion} className={styles.row}>
      <PullStateIcon state={pull.state} />
      <span className={styles.main}>
        {/* The link's ::after covers the whole row; the issue keys sit above it. */}
        <Link to="/pull-requests/$pullRequestId" params={{ pullRequestId: pull.id }} className={styles.title}>
          <span className={styles.srOnly}>{PULL_STATE_LABEL[pull.state]}: </span>
          {pull.title}
        </Link>
        <span className={styles.subline}>
          <span className={styles.repository}>
            {pull.repository.name}#{pull.number}
          </span>
          {pull.author && <span className={styles.author}>{pull.author.name}</span>}
          <span className={styles.compact}>{relativeTime(pull.updatedAt)}</span>
        </span>
      </span>
      <span className={styles.issues}>
        {pull.issues.slice(0, 2).map((key) => (
          <Link key={key} to="/issues/$issueKey" params={{ issueKey: key }} className={styles.issue}>
            {key}
          </Link>
        ))}
        {pull.issues.length > 2 && (
          <span className={styles.issue} title={pull.issues.join(', ')}>
            +{pull.issues.length - 2}
          </span>
        )}
      </span>
      <span className={styles.review} data-review={pull.reviewState}>
        {isOpen && review}
      </span>
      <span className={styles.checks} title={CHECKS_LABEL[pull.checksState]}>
        {isOpen && pull.checksState !== 'none' && (
          <>
            <CheckGlyph state={pull.checksState} />
            <span className={styles.srOnly}>{CHECKS_LABEL[pull.checksState]}</span>
          </>
        )}
      </span>
      <LineCount pull={pull} className={styles.lines} />
      <span className={styles.time} title={`Changed ${ago(pull.updatedAt)}`}>
        {relativeTime(pull.updatedAt)}
      </span>
    </motion.li>
  )
}

export function PullList({ pulls }: { pulls: ListedPullRequest[] }) {
  return (
    <ul className={styles.rows}>
      <AnimatePresence initial={false} mode="popLayout">
        {pulls.map((pull) => (
          <Row key={pull.id} pull={pull} />
        ))}
      </AnimatePresence>
    </ul>
  )
}

export function PullListLoading() {
  return (
    <ul className={styles.rows} aria-busy="true" aria-label="Loading pull requests">
      {[52, 38, 61, 45, 56].map((width, index) => (
        <li key={index} className={`${styles.row} ${styles.rowPlaceholder}`} aria-hidden="true">
          <span className={styles.placeholder} style={{ width: 14, height: 14 }} />
          <span className={styles.main}>
            <span className={styles.placeholder} style={{ width: `${width}%` }} />
            <span className={styles.placeholder} style={{ width: `${width - 20}%`, marginTop: 8 }} />
          </span>
        </li>
      ))}
    </ul>
  )
}
