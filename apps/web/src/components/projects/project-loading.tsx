import { IssueListLoading } from '@/components/issues/issue-list'
import styles from './project-page.module.css'

export function LoadingProject() {
  return (
    <div className={styles.scroll} aria-busy="true" aria-label="Loading project">
      <div className={styles.layout} aria-hidden="true">
        <div className={styles.head}>
          <span className={styles.placeholder} style={{ width: 64 }} />
          <span className={styles.placeholder} style={{ width: '48%', height: 22 }} />
          <span className={styles.placeholder} style={{ width: '70%' }} />
          <span className={styles.placeholder} style={{ width: '86%' }} />
        </div>
        <div className={styles.side}>
          <div className={styles.sideInner}>
            {[54, 46, 60, 40].map((width, index) => (
              <span key={index} className={styles.placeholderRow}>
                <span className={styles.placeholder} style={{ width: 52 }} />
                <span className={styles.placeholder} style={{ width: `${width}%` }} />
              </span>
            ))}
          </div>
        </div>
        <div className={styles.issuesArea}>
          <IssueListLoading groups={[4]} />
        </div>
      </div>
    </div>
  )
}
