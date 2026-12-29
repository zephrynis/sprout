import { Delete02Icon, PencilEdit01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Markdown } from '@/components/markdown/markdown'
import { TextComposer } from '@/components/markdown/text-composer'
import {
  BackLink,
  CrumbSeparator,
  CurrentCrumb,
  DetailHeader,
  DetailLayout,
  DetailLoading,
  DetailPage,
  HeaderMenuButton,
  Placeholder,
  detailState,
  detailTitle,
} from '@/components/page/detail-page'
import { TeamIcon } from '@/components/teams/team-icon'
import { ActionItem, ActionMenu } from '@/components/ui/action-menu'
import { Button } from '@/components/ui/button/button'
import { ButtonLink } from '@/components/ui/button-link'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { EditableText } from '@/components/ui/editable-text'
import { EmptyState } from '@/components/ui/empty-state/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Icon } from '@/components/ui/lib/icons'
import { Property, PropertyList, PropertySection } from '@/components/ui/property'
import propertyStyles from '@/components/ui/property.module.css'
import type { Doc, Team } from '@/lib/api/client'
import { ago, fullDate } from '@/lib/dates'
import { hasDraft } from '@/lib/has-draft'
import { askBeforeLeaving } from '@/lib/may-leave'
import { queryClient } from '@/lib/query-client'
import { viewerIn } from '@/lib/session'
import { type DocDetail, type SyncedDoc, useCopyViewer, useDeleteDoc, useDocDetail, useTeams, useUpdateDoc } from '@/lib/sync'
import styles from './doc-page.module.css'

const MAX_LENGTH = 100_000

interface Editing {
  isEditing: boolean
  setIsEditing: (isEditing: boolean) => void
  /** Whether someone else deleted the document meanwhile, so that what was typed can only be copied. */
  isGone: boolean
}

/** The text, with a button that swaps it for a field. What was typed stays there if saving fails. */
function DocText({ id, text: { content, revision }, isEditing, setIsEditing, isGone }: { id: string; text: Pick<Doc, 'content' | 'revision'> } & Editing) {
  const update = useUpdateDoc(id)

  if (isEditing) {
    return (
      <div className={styles.editor}>
        <TextComposer
          autoFocus
          allowEmpty
          breaks
          label="Write in Markdown"
          initial={content}
          submitLabel="Save"
          maxLength={MAX_LENGTH}
          isClosed={isGone}
          note={isGone && <span role="status">This document was deleted while you were writing, so it can no longer be saved. Copy what you want to keep.</span>}
          cancelLabel={isGone ? 'Discard' : 'Cancel'}
          onCancel={() => setIsEditing(false)}
          onSubmit={async (body) => {
            const next = body.trimEnd()
            // If there is a newer version by now, the field says so before this can replace it.
            if (next !== content) await update.mutateAsync({ content: next, baseRevision: revision })
            setIsEditing(false)
            return true
          }}
        />
      </div>
    )
  }
  const isEmpty = content.trim() === ''
  return (
    <div className={styles.text}>
      <Button size="sm" variant="secondary" onClick={() => setIsEditing(true)}>
        <Icon icon={PencilEdit01Icon} size={14} />
        {isEmpty ? 'Start writing' : 'Edit'}
      </Button>
      {isEmpty ? <p className={styles.empty}>Nothing is written here yet.</p> : <Markdown breaks>{content}</Markdown>}
    </div>
  )
}

function DocProperties({ doc, team }: { doc: SyncedDoc; team: Team | undefined }) {
  const rows = [
    ['Created', fullDate(doc.createdAt), doc.createdBy],
    ['Edited', ago(doc.updatedAt), doc.updatedBy],
  ] as const
  return (
    <PropertySection id="doc-properties" title="Properties">
      <PropertyList>
        {team && (
          <Property label="Team">
            <span className={propertyStyles.static}>
              <TeamIcon team={team} />
              <span className={propertyStyles.text}>{team.name}</span>
            </span>
          </Property>
        )}
        {rows.map(([label, when, person]) => (
          <Property key={label} label={label}>
            <span className={styles.when}>
              {when}
              {person && <span className={styles.person}>by {person.name}</span>}
            </span>
          </Property>
        ))}
      </PropertyList>
    </PropertySection>
  )
}

function LoadedDoc({
  doc,
  team,
  text,
  error,
  onRetry,
  ...editing
}: { doc: SyncedDoc; team: Team | undefined; text: DocDetail['text']; error: Error | null; onRetry: () => void } & Editing) {
  const update = useUpdateDoc(doc.id)
  return (
    <DetailLayout
      label="Document"
      head={
        editing.isGone ? (
          <h1 className={detailTitle}>{doc.title}</h1>
        ) : (
          <EditableText value={doc.title} onCommit={(title) => update.mutateAsync({ title })} label="Title" required maxLength={200} className={detailTitle} />
        )
      }
      side={<DocProperties doc={doc} team={team} />}
    >
      {text ? (
        <DocText id={doc.id} text={text} {...editing} />
      ) : error ? (
        <ErrorState title="The text could not be loaded" onRetry={onRetry} />
      ) : (
        <div className={styles.loading} aria-busy="true" aria-label="Loading text">
          {['92%', '78%', '84%'].map((width) => (
            <Placeholder key={width} width={width} />
          ))}
        </div>
      )}
    </DetailLayout>
  )
}

/**
 * A document's page, to read and to edit. It starts anew for each document, and once someone else is signed in,
 * nobody is, or another workspace is open: nothing of the one before may stay, and that it is missing there does
 * not mean that it was deleted.
 */
export function DocPage({ docId }: { docId: string }) {
  const viewer = useCopyViewer()
  return <ViewedDoc key={`${viewer} ${docId}`} docId={docId} viewer={viewer} />
}

function ViewedDoc({ docId, viewer }: { docId: string; viewer: string }) {
  const navigate = useNavigate()
  const detail = useDocDetail(docId)
  const deleteDoc = useDeleteDoc(docId)
  const [isConfirming, setIsConfirming] = useState(false)
  /** As it was when deleting it began. It is gone from the copy from then on, but the page stays until that is done. */
  const [deleted, setDeleted] = useState<DocDetail | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  /** As it was last seen. While someone writes, the page stays with that if the document leaves the copy, so their text is not lost. */
  const [seen, setSeen] = useState<Pick<DocDetail, 'doc' | 'text'>>(detail)
  if (detail.doc && (detail.doc !== seen.doc || detail.text !== seen.text)) setSeen({ doc: detail.doc, text: detail.text })
  const isKept = !deleted && !detail.doc && isEditing
  const isGone = isKept && detail.doc === null
  const { doc, text, error, retry } = deleted ?? (isKept ? { ...detail, ...seen } : detail)
  const team = useTeams()?.find(({ id }) => id === doc?.teamId)
  // With nothing left to save it to, this may be the only copy of the text.
  // Once the session is another one, it is too late to ask, and this must not hold up what comes next.
  const hasUnsaved = () => viewerIn(queryClient) === viewer && (isGone || hasDraft())
  const blocker = useBlocker({ shouldBlockFn: () => !deleted && hasUnsaved(), enableBeforeUnload: hasUnsaved, withResolver: true })

  /** Tells whoever wants to log out or open another workspace what was decided. */
  const [answer, setAnswer] = useState<{ give: (mayLeave: boolean) => void } | null>(null)
  useEffect(() => askBeforeLeaving(async () => !hasUnsaved() || new Promise((give) => setAnswer({ give }))))
  function decide(mayLeave: boolean) {
    answer?.give(mayLeave)
    setAnswer(null)
    if (mayLeave) blocker.proceed?.()
    else blocker.reset?.()
  }

  function confirmDelete() {
    setDeleted(detail)
    deleteDoc.mutate(undefined, {
      onSuccess: () => {
        setIsConfirming(false)
        void (team ? navigate({ to: '/teams/$teamKey/docs', params: { teamKey: team.key }, replace: true }) : navigate({ to: '/inbox', replace: true }))
      },
      onError: () => setDeleted(null),
    })
  }

  let body
  if (doc) {
    body = <LoadedDoc doc={doc} team={team} text={text} error={error} onRetry={retry} isEditing={isEditing} setIsEditing={setIsEditing} isGone={isGone} />
  } else if (doc === undefined && !error) {
    body = <DetailLoading label="Loading document" />
  } else if (doc === undefined) {
    body = <ErrorState className={detailState} title="This document could not be loaded" onRetry={retry} />
  } else {
    body = (
      <EmptyState
        className={detailState}
        icon={<Icon icon={Search01Icon} size={20} />}
        title="Document not found"
        description="It may have been deleted, or the link may be wrong."
        action={
          <ButtonLink data-primary to="/inbox">
            Go to inbox
          </ButtonLink>
        }
      />
    )
  }

  return (
    <DetailPage title={doc === null ? 'Document not found' : (doc?.title ?? 'Document')}>
      <DetailHeader
        crumbs={
          <>
            {team && (
              <>
                <BackLink to="/teams/$teamKey/docs" params={{ teamKey: team.key }}>
                  {team.name} docs
                </BackLink>
                <CrumbSeparator />
              </>
            )}
            {doc && <CurrentCrumb canShrink>{doc.title}</CurrentCrumb>}
          </>
        }
      >
        {doc && !isGone && (
          <ActionMenu label="Document actions" trigger={<HeaderMenuButton label="Document actions" />}>
            <ActionItem icon={<Icon icon={Delete02Icon} size={16} />} onSelect={() => setIsConfirming(true)} danger>
              Delete document
            </ActionItem>
          </ActionMenu>
        )}
      </DetailHeader>

      {body}

      <ConfirmDialog
        open={isConfirming && !isGone}
        onClose={() => {
          setIsConfirming(false)
          deleteDoc.reset()
        }}
        title="Delete this document?"
        description={`This permanently deletes “${doc?.title ?? ''}” for everyone in the workspace. It cannot be undone.`}
        error={deleteDoc.isError && 'The document could not be deleted. Try again.'}
        confirmLabel="Delete document"
        isPending={deleteDoc.isPending}
        onConfirm={confirmDelete}
      />
      <ConfirmDialog
        open={answer !== null || blocker.status === 'blocked'}
        onClose={() => decide(false)}
        title="Discard what you wrote?"
        description={
          isGone
            ? 'This document was deleted, so what you wrote is lost if you leave now.'
            : 'Your changes to this document are not saved yet, and are lost if you leave now.'
        }
        cancelLabel="Keep writing"
        confirmLabel="Discard"
        onConfirm={() => decide(true)}
      />
    </DetailPage>
  )
}
