import styles from './issue-page.module.css'

export function LoadingIssue() {
  return (
    <div className={styles.scroll} aria-busy="true" aria-label="Loading issue">
      <div className={styles.layout} aria-hidden="true">
        <div className={styles.head}>
          <span className={styles.placeholder} style={{ width: '62%', height: 20 }} />
          <span className={styles.placeholder} style={{ width: '92%' }} />
          <span className={styles.placeholder} style={{ width: '78%' }} />
        </div>
        <div className={styles.side}>
          <div className={styles.sideInner}>
            {[54, 46, 60, 40, 52].map((width, index) => (
              <span key={index} className={styles.placeholderRow}>
                <span className={styles.placeholder} style={{ width: 56 }} />
                <span className={styles.placeholder} style={{ width: `${width}%` }} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
