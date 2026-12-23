import { useSession } from '@/lib/session'
import { ChooseRepositoriesDialog } from './choose-repositories-dialog'
import { ConnectionList } from './connection-list'
import { Notice, type ReturnSearch, returnError } from './notice'
import { RecordedActions } from './recorded-actions'
import { ShownRepositories } from './shown-repositories'

/** The services a workspace is connected to. Owners change them; members can look. */
export function WorkspaceIntegrationsPage({ result, onDismiss }: { result: ReturnSearch; onDismiss: () => void }) {
  const isOwner = useSession()?.role === 'owner'
  return (
    <>
      {result.error && (
        <Notice tone="error" onClose={onDismiss}>
          {returnError(result.error)}
        </Notice>
      )}
      <ConnectionList
        owner="workspace"
        canManage={isOwner}
        title="Connected services"
        description={
          isOwner
            ? 'Shared by everyone in this workspace. They stay when the person who added them leaves.'
            : 'Shared by everyone in this workspace. Only its owners can change them.'
        }
      />
      <ShownRepositories canManage={isOwner} />
      {isOwner && <RecordedActions scope="workspace" />}
      {isOwner && result.setup && <ChooseRepositoriesDialog setupId={result.setup} onClose={onDismiss} />}
    </>
  )
}
