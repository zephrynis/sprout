import { ArrowUpRight01Icon, Delete02Icon, Mail01Icon, PackageIcon } from '@hugeicons/core-free-icons'
import agentStyles from '@/components/agents/runs.module.css'
import { Icon } from '@/components/ui/lib/icons'
import { type ReleaseNotification, timeInWords } from '@/lib/api/client'
import styles from './issue-preview.module.css'
import { BarButton, PreviewBar } from './preview-parts'

/** News about a release of Sprout, for administrators. What changed is on its page on GitHub. */
export function ReleasePreview({
  notification,
  onBack,
  onMarkUnread,
  onDelete,
}: {
  notification: ReleaseNotification
  onBack: () => void
  onMarkUnread: () => void
  onDelete: () => void
}) {
  const { version, url } = notification.release
  const openNotes = (
    <a href={url} target="_blank" rel="noreferrer" className={styles.openIssue} data-primary="">
      <span>Open release notes</span>
      <Icon icon={ArrowUpRight01Icon} size={16} />
    </a>
  )
  return (
    <>
      <PreviewBar
        onBack={onBack}
        actions={
          <>
            <BarButton label="Mark as unread" icon={Mail01Icon} shortcut="toggleRead" onClick={onMarkUnread} />
            <BarButton label="Delete notification" icon={Delete02Icon} shortcut="remove" onClick={onDelete} />
            {openNotes}
          </>
        }
      >
        <span className={styles.crumbKey}>{version}</span>
      </PreviewBar>
      <div className={styles.previewScroll}>
        <article className={styles.previewBody} aria-label={`Sprout ${version}`}>
          <section className={styles.eventBlock} aria-label="What happened">
            <div className={styles.event}>
              <span className={`${styles.eventAvatar} ${agentStyles.agentMark}`} aria-hidden="true">
                <Icon icon={PackageIcon} size={16} />
              </span>
              <p className={styles.eventText}>
                <span className={styles.eventActor}>Sprout</span> has a new release
                <span className={styles.eventTime}> · {timeInWords(notification.time)}</span>
              </p>
            </div>
          </section>
          <section className={styles.issue} aria-label="Release">
            <h2 className={styles.issueTitle}>Sprout {version}</h2>
            <div className={styles.previewNote}>
              <p>Read the release notes and back up the database before you update this installation. You get this because you are one of its administrators.</p>
            </div>
            <div className={styles.issueFooter}>{openNotes}</div>
          </section>
        </article>
      </div>
    </>
  )
}
