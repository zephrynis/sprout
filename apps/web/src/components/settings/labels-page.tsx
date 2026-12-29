import { Delete02Icon, PlusSignIcon, Tag01Icon } from '@hugeicons/core-free-icons'
import { memo, useCallback, useMemo, useState } from 'react'
import { countBy } from '@/components/issues/issue-meta'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
import { Keys } from '@/components/ui/keys'
import { Icon } from '@/components/ui/lib/icons'
import { RowCheck, SelectionBar } from '@/components/ui/selection-bar'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { useRowSelection } from '@/hooks/use-row-selection'
import { messageOf } from '@/lib/api/client'
import { useIsGuest, useSession } from '@/lib/session'
import { useShortcut } from '@/lib/shortcuts'
import { useCreateLabel, useDeleteLabels, useIssues, useLabels, useRenameLabel, useSyncStatus } from '@/lib/sync'
import { showFailure } from '@/lib/toasts'
import type { Named } from '@/lib/types'
import styles from './labels-page.module.css'
import { NewRowName, RowName } from './row-name'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'

const issueCount = (count: number) => `${count} ${count === 1 ? 'issue' : 'issues'}`
const labelIcon = <Icon icon={Tag01Icon} size={16} className="mx-px shrink-0 text-muted-foreground" />

const countText = (count: number) => <span className="text-xs text-muted-foreground tabular-nums">{count ? issueCount(count) : 'Unused'}</span>

const LabelRow = memo(function LabelRow({
  label,
  count,
  isActive,
  isSelected,
  deleteTitle,
  onDelete,
}: {
  label: Named
  count: number
  isActive: boolean
  isSelected: boolean
  deleteTitle: string
  onDelete: (id: string) => void
}) {
  const rename = useRenameLabel()
  return (
    <li data-id={label.id} data-active={isActive || undefined} data-selected={isSelected || undefined} className={`${row} ${styles.row}`}>
      <RowCheck label={`Select ${label.name}`} checked={isSelected} />
      {labelIcon}
      <RowName id={label.id} name={label.name} rename={rename} />
      {countText(count)}
      <SettingsButton compact variant="ghost" title={deleteTitle} aria-label={deleteTitle} onClick={() => onDelete(label.id)}>
        <Icon icon={Delete02Icon} size={14} />
      </SettingsButton>
    </li>
  )
})

const nameOf = (labels: Named[]) => (labels.length === 1 ? labels[0].name : `${labels.length} labels`)

/** `count`: how many issues have any of them. Others can be in private teams that whoever deletes them is not in. */
function DeleteDialog({ labels, count, onClose }: { labels: Named[]; count: number; onClose: () => void }) {
  const remove = useDeleteLabels()
  const isOne = labels.length === 1
  const these = isOne ? 'this label' : 'these labels'
  return (
    <ConfirmDialog
      title={`Delete ${nameOf(labels)}?`}
      description={count ? `${issueCount(count)} that you can see will lose ${these}. This cannot be undone.` : `No issue that you can see has ${these}. This cannot be undone.`}
      error={remove.isError && messageOf(remove.error, `${isOne ? 'The label' : 'The labels'} could not be deleted. Try again.`)}
      confirmLabel={isOne ? 'Delete label' : 'Delete labels'}
      isPending={remove.isPending}
      onConfirm={() => remove.mutate(labels.map(({ id }) => id), { onSuccess: onClose })}
      onClose={onClose}
    />
  )
}

/** The labels that issues in the workspace can have. Everyone but guests can add one, and owners rename and delete them. */
export function LabelsPage() {
  const isOwner = useSession()?.role === 'owner'
  const isGuest = useIsGuest()
  const labels = useLabels()
  const issues = useIssues()
  const counts = useMemo(() => countBy(issues ?? [], (issue) => issue.labels.map(({ id }) => id)), [issues])
  const { state, retry } = useSyncStatus()
  const create = useCreateLabel()
  /** What is in the field for a new one. Null while there is none. */
  const [adding, setAdding] = useState<string | null>(null)
  const [deletingIds, setDeletingIds] = useState<string[]>([])
  const deleting = labels?.filter(({ id }) => deletingIds.includes(id)) ?? []
  const ids = useMemo(() => (isOwner ? (labels ?? []).map(({ id }) => id) : []), [isOwner, labels])
  const { active, selected, clear, targets, rowOf, listProps } = useRowSelection(ids)
  const remove = useCallback((id: string) => setDeletingIds(selected.includes(id) ? selected : [id]), [selected])
  useShortcut('remove', () => targets().length > 0 && setDeletingIds(targets()))
  useShortcut('open', () => {
    const name = active && rowOf(active.id)?.querySelector('textarea')
    if (!name) return false
    name.focus()
    name.select()
  })

  function add(name: string) {
    setAdding(null)
    create.mutateAsync(name).catch((error: unknown) => {
      showFailure(messageOf(error, 'The label could not be added. Try again.'))
      // The field takes the focus, which would save a label's name while it is being changed.
      if (!document.activeElement?.matches('textarea')) setAdding((current) => current ?? name)
    })
  }

  return (
    <Section
      title="Labels"
      description={isOwner ? undefined : 'Only workspace owners can rename or delete these.'}
      action={
        labels && !isGuest && (
          <SettingsButton onClick={() => setAdding('')}>
            <Icon icon={PlusSignIcon} size={14} />
            Add label
          </SettingsButton>
        )
      }
    >
      {!labels && state !== 'failed' ? (
        <SkeletonBlock label="Loading labels" className="h-48" />
      ) : !labels ? (
        <ErrorState title="Labels could not be loaded" onRetry={retry} />
      ) : labels.length === 0 && adding === null ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No labels yet.</p>
      ) : (
        <div className={styles.list} data-selecting={selected.length > 0 || undefined}>
          <ul className="rounded-lg border" {...listProps}>
            {labels.map((label) => {
              const count = counts[label.id] ?? 0
              if (!isOwner) {
                return (
                  <li key={label.id} className={row}>
                    {labelIcon}
                    <p className="min-w-0 flex-1 font-medium">{label.name}</p>
                    {countText(count)}
                  </li>
                )
              }
              const isSelected = selected.includes(label.id)
              return (
                <LabelRow
                  key={label.id}
                  label={label}
                  count={count}
                  isActive={active?.id === label.id}
                  isSelected={isSelected}
                  deleteTitle={`Delete ${isSelected && selected.length > 1 ? `${selected.length} labels` : label.name}`}
                  onDelete={remove}
                />
              )
            })}
            {adding !== null && (
              <li className={isOwner ? `${row} ${styles.row}` : row}>
                {labelIcon}
                <NewRowName label="New label" defaultValue={adding} onSave={add} onClose={() => setAdding(null)} />
              </li>
            )}
          </ul>
          {selected.length > 0 && (
            <SelectionBar label="Selected labels" count={selected.length} onClear={clear}>
              <button type="button" onClick={() => setDeletingIds(selected)}>
                <Icon icon={Delete02Icon} size={16} />
                Delete
                <Keys id="remove" />
              </button>
            </SelectionBar>
          )}
        </div>
      )}
      {deleting.length > 0 && (
        <DeleteDialog
          labels={deleting}
          count={(issues ?? []).filter((issue) => issue.labels.some(({ id }) => deletingIds.includes(id))).length}
          onClose={() => setDeletingIds([])}
        />
      )}
    </Section>
  )
}
