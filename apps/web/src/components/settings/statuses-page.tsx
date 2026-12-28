import { Delete02Icon, DragDropVerticalIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { Reorder, useDragControls } from 'motion/react'
import { type ReactNode, useRef, useState } from 'react'
import { ISSUE_STATUS_LABEL, ISSUE_STATUS_ORDER, StatusGlyph } from '@/components/issues/issue-meta'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EditableText } from '@/components/ui/editable-text'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { motionTokens } from '@/components/ui/motion-tokens'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { messageOf } from '@/lib/api/client'
import { statusesQuery, useCreateStatus, useDeleteStatus, useMoveStatus, useRenameStatus } from '@/lib/api/queries'
import { useSession } from '@/lib/session'
import type { IssueStatus, WorkspaceStatus } from '@/lib/types'
import { SettingsButton } from './settings-button'
import { Section, row } from './settings-layout'
import styles from './statuses-page.module.css'

const CATEGORY_HINT: Partial<Record<IssueStatus, string>> = {
  todo: 'New issues get the first one.',
  done: 'Counts towards the progress of projects and parent issues.',
}

/** An empty row at the end of a category, which becomes a status on Enter or when focus leaves it, like the names above it. */
function NewStatusRow({ category, onClose }: { category: IssueStatus; onClose: () => void }) {
  const create = useCreateStatus()
  return (
    <li className={`${row} ${styles.row}`}>
      <span className={styles.handle} />
      <StatusGlyph status={category} />
      <input
        autoFocus
        maxLength={60}
        autoComplete="off"
        placeholder="Name"
        aria-label={`New status in ${ISSUE_STATUS_LABEL[category]}`}
        readOnly={create.isPending}
        className={styles.newName}
        onBlur={({ currentTarget: field }) => {
          const name = field.value.trim()
          if (!name) onClose()
          else if (!create.isPending) create.mutate({ name, category }, { onSuccess: onClose, onError: () => field.focus() })
        }}
        onKeyDown={({ key, currentTarget: field }) => {
          if (key === 'Escape') field.value = ''
          if (key === 'Escape' || key === 'Enter') field.blur()
        }}
      />
    </li>
  )
}

/** `next`: where its issues go. Missing if someone else has just removed the others, and then this one has to stay. */
function DeleteDialog({ status, next, onClose }: { status: WorkspaceStatus; next?: WorkspaceStatus; onClose: () => void }) {
  const remove = useDeleteStatus()
  return (
    <ConfirmDialog
      title={`Delete ${status.name}?`}
      description={next ? `Issues with this status move to ${next.name}.` : 'Every group needs a status.'}
      error={remove.isError && messageOf(remove.error, 'The status could not be deleted. Try again.')}
      confirmLabel="Delete status"
      isPending={remove.isPending}
      isDisabled={!next}
      onConfirm={() => remove.mutate(status.id, { onSuccess: onClose })}
      onClose={onClose}
    />
  )
}

const SLIDE = { layout: { duration: motionTokens.duration.fast } }

/** A row that is dragged by its handle or, once it has focus, picked up with Space and moved with the arrow keys. */
function StatusRow({
  status,
  category,
  isOnly,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  status: WorkspaceStatus
  /** The one it is in on the page, which is saved a moment later. */
  category: IssueStatus
  /** The last one of a category has to stay there. */
  isOnly: boolean
  onDelete: () => void
  onDragStart: () => void
  onDragEnd: () => void
}) {
  const controls = useDragControls()
  const rename = useRenameStatus()
  return (
    <Reorder.Item
      value={status.id}
      dragListener={false}
      dragControls={controls}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      whileDrag={{ scale: 1.01 }}
      transition={SLIDE}
      aria-label={`${status.name}. Press Space to pick it up, and the arrow keys to move it`}
      className={`${row} ${styles.row}`}
    >
      <span
        aria-hidden="true"
        title={isOnly ? 'Every group needs a status' : 'Drag to move'}
        className={styles.handle}
        data-disabled={isOnly || undefined}
        onPointerDown={(event) => !isOnly && controls.start(event)}
      >
        <Icon icon={DragDropVerticalIcon} size={16} />
      </span>
      <StatusGlyph status={category} />
      <div className="min-w-0 flex-1">
        <EditableText
          // Back to the saved name if it was refused.
          value={rename.isPending ? rename.variables.name : status.name}
          onCommit={(name) => rename.mutate({ id: status.id, name })}
          label={`Name of ${status.name}`}
          required
          maxLength={60}
          className={styles.name}
        />
      </div>
      {!isOnly && (
        <SettingsButton compact variant="ghost" title="Delete" aria-label={`Delete ${status.name}`} onClick={onDelete}>
          <Icon icon={Delete02Icon} size={14} />
        </SettingsButton>
      )}
    </Reorder.Item>
  )
}

type Order = Record<IssueStatus, WorkspaceStatus[]>
const byCategory = (statuses: WorkspaceStatus[]) =>
  Object.fromEntries(ISSUE_STATUS_ORDER.map((category) => [category, statuses.filter((status) => status.category === category)])) as Order

function Category({ category, onAdd, children }: { category: IssueStatus; onAdd?: () => void; children: ReactNode }) {
  const label = ISSUE_STATUS_LABEL[category]
  return (
    <section className="flex flex-col gap-2" aria-labelledby={`status-${category}`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 id={`status-${category}`} className="font-medium">
            {label}
          </h3>
          {CATEGORY_HINT[category] && <p className="text-xs text-muted-foreground">{CATEGORY_HINT[category]}</p>}
        </div>
        {onAdd && (
          <SettingsButton compact aria-label={`Add a status to ${label}`} onClick={onAdd}>
            <Icon icon={PlusSignIcon} size={14} />
            Add
          </SettingsButton>
        )}
      </div>
      {children}
    </section>
  )
}

function StatusEditor({ saved }: { saved: Order }) {
  const move = useMoveStatus()
  /** What was moved, until that is saved. */
  const [moved, setMoved] = useState<Order | null>(null)
  const isDragging = useRef(false)
  const [adding, setAdding] = useState<IssueStatus | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const all = Object.values(saved).flat()
  const deleting = all.find(({ id }) => id === deletingId)

  const save = (id: string, category: IssueStatus, position: number) =>
    move.mutate({ id, category, position }, { onSettled: () => isDragging.current || setMoved(null) })

  return (
    // What is dragged between two groups leaves the one, which must not be empty, and then joins the other.
    <Reorder.Board canMove={(_id, from) => from.length > 1}>
      {ISSUE_STATUS_ORDER.map((category) => {
        const statuses = (moved ?? saved)[category]
        return (
          <Category key={category} category={category} onAdd={() => setAdding(category)}>
            <Reorder.Group
              axis="y"
              values={statuses.map(({ id }) => id)}
              onReorder={(ids, id) => {
                const next = ids.flatMap((one) => all.find((status) => status.id === one) ?? [])
                setMoved((current) => ({ ...(current ?? saved), [category]: next }))
                // With the keyboard every step is saved, and a drag once it ends.
                if (!isDragging.current && ids.includes(id)) save(id, category, ids.indexOf(id))
              }}
              className="rounded-lg border"
            >
              {statuses.map((status, index) => (
                <StatusRow
                  key={status.id}
                  status={status}
                  category={category}
                  isOnly={saved[status.category].length === 1}
                  onDelete={() => setDeletingId(status.id)}
                  onDragStart={() => {
                    isDragging.current = true
                  }}
                  onDragEnd={() => {
                    isDragging.current = false
                    if (moved) save(status.id, category, index)
                  }}
                />
              ))}
              {adding === category && (
                <NewStatusRow category={category} onClose={() => setAdding((current) => (current === category ? null : current))} />
              )}
            </Reorder.Group>
          </Category>
        )
      })}
      {deleting && (
        <DeleteDialog
          status={deleting}
          next={saved[deleting.category].find(({ id }) => id !== deleting.id)}
          onClose={() => setDeletingId(null)}
        />
      )}
    </Reorder.Board>
  )
}

function StatusList({ saved }: { saved: Order }) {
  return ISSUE_STATUS_ORDER.map((category) => (
    <Category key={category} category={category}>
      <ul className="rounded-lg border">
        {saved[category].map(({ id, name }) => (
          <li key={id} className={row}>
            <StatusGlyph status={category} />
            <p className="min-w-0 flex-1 font-medium">{name}</p>
          </li>
        ))}
      </ul>
    </Category>
  ))
}

/** The statuses that issues in the workspace can have. Owners change them. */
export function StatusesPage() {
  const isOwner = useSession()?.role === 'owner'
  const statuses = useQuery(statusesQuery)
  return (
    <Section
      title="Statuses"
      description={isOwner ? undefined : 'Only workspace owners can change these.'}
    >
      {statuses.isPending ? (
        <SkeletonBlock label="Loading statuses" className="h-48" />
      ) : statuses.isError ? (
        <ErrorState title="Statuses could not be loaded" onRetry={() => statuses.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">{isOwner ? <StatusEditor saved={byCategory(statuses.data)} /> : <StatusList saved={byCategory(statuses.data)} />}</div>
      )}
    </Section>
  )
}
