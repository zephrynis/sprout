import { BlockedIcon, Cancel01Icon, Clock01Icon, Link01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { PickDialog } from '@/components/pull-requests/pick-dialog'
import pullStyles from '@/components/pull-requests/pull-properties.module.css'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { Icon } from '@/components/ui/lib/icons'
import { PropertySection } from '@/components/ui/property'
import { useIssues } from '@/lib/sync'
import type { Issue, IssueRef, RelationType } from '@/lib/types'
import { relationTo, useChangeIssues } from './change-issues'
import { RELATION_WORDS, StatusGlyph } from './issue-meta'
import styles from './issue-properties.module.css'
import { useIssueAddress } from './new-issues'

const KINDS: { type: RelationType; title: string; icon: typeof Link01Icon; refsOf: (issue: Issue) => IssueRef[] }[] = [
  { type: 'blocked_by', title: 'Blocked by', icon: Clock01Icon, refsOf: (issue) => issue.blockedBy },
  { type: 'blocking', title: 'Blocking', icon: BlockedIcon, refsOf: (issue) => issue.blocking },
  { type: 'related', title: 'Related to', icon: Link01Icon, refsOf: (issue) => issue.related },
]

function RelatedIssue({ related, onRemove }: { related: IssueRef; onRemove: () => void }) {
  return (
    <li className={pullStyles.item}>
      <Link
        to="/issues/$issueKey"
        params={{ issueKey: useIssueAddress(related) }}
        className={`${styles.ref} ${pullStyles.issue}`}
        title={related.title}
      >
        <StatusGlyph status={related.status} />
        <span className={styles.refKey}>{related.key}</span>
        <span className={styles.refText}>{related.title}</span>
      </Link>
      <button type="button" className={pullStyles.small} aria-label={`Remove the relation to ${related.key}`} title="Remove" onClick={onRemove}>
        <Icon icon={Cancel01Icon} size={14} />
      </button>
    </li>
  )
}

/** Finds an issue that is not yet this to `issue`. Offers those there were when it was opened, the newest first. */
function RelationDialog({ issue, type, onPick, onClose }: { issue: Issue; type: RelationType; onPick: (other: Issue) => void; onClose: () => void }) {
  const issues = useIssues() ?? []
  const [candidates] = useState(() => issues.filter((other) => other.id !== issue.id && relationTo(issue, other.id) !== type).reverse())
  return (
    <PickDialog
      open
      onClose={onClose}
      title={`${issue.key} is ${RELATION_WORDS[type]}…`}
      description="It shows on both issues. If the two have another relation, this one takes its place."
      placeholder="Search issues"
      items={candidates.map(({ id, key, title, status }) => ({ id, name: key, title, icon: <StatusGlyph status={status} /> }))}
      onPick={(id) => onPick(candidates.find((candidate) => candidate.id === id)!)}
    />
  )
}

/** The issues that this one waits for, holds up or is related to, and ways to add and remove them. */
export function IssueRelations({ issue }: { issue: Issue }) {
  const [adding, setAdding] = useState<RelationType | null>(null)
  const { setRelation } = useChangeIssues()
  const shown = KINDS.map((kind) => ({ ...kind, refs: kind.refsOf(issue) })).filter(({ refs }) => refs.length > 0)

  return (
    <PropertySection id="issue-relations" title="Relations">
      {shown.length > 0 ? (
        <div className={styles.refs}>
          {shown.map(({ type, title, refs }) => (
            <div key={type} className={styles.refGroup}>
              <h3 className={styles.refTitle}>{title}</h3>
              <ul className={styles.refList}>
                {refs.map((related) => (
                  <RelatedIssue
                    key={related.id ?? related.key}
                    related={related}
                    onRemove={() => setRelation(issue, { id: related.id ?? related.key, key: related.key }, null)}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.muted}>No blockers or related issues.</p>
      )}
      <div className={pullStyles.buttons}>
        <ActionMenu
          label="Add a relation to another issue"
          align="start"
          trigger={
            <button type="button" className={pullStyles.textButton}>
              <Icon icon={PlusSignIcon} size={14} />
              Add relation
            </button>
          }
        >
          {KINDS.map(({ type, title, icon }) => (
            <ActionItem key={type} icon={<Icon icon={icon} size={16} />} onSelect={() => setAdding(type)}>
              {title}…
            </ActionItem>
          ))}
        </ActionMenu>
      </div>
      {/* Mounted only while open, so every opening starts with an empty search. */}
      {adding && (
        <RelationDialog
          issue={issue}
          type={adding}
          onClose={() => setAdding(null)}
          onPick={(other) => {
            setAdding(null)
            setRelation(issue, other, adding)
          }}
        />
      )}
    </PropertySection>
  )
}
