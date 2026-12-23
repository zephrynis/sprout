import { useQuery } from '@tanstack/react-query'
import { connectionsQuery, linkedSignInsQuery } from '@/lib/api/queries'
import { ConnectionList } from './connection-list'
import { LinkedSignIns } from './linked-sign-ins'
import { Notice, type ReturnSearch, returnError } from './notice'
import { RecordedActions } from './recorded-actions'

/** A person's accounts elsewhere: those they sign in with, and those Sprout can use for them. */
export function ConnectedAccountsPage({ result, onDismiss }: { result: ReturnSearch; onDismiss: () => void }) {
  const connected = useQuery(connectionsQuery('personal')).data?.find(({ id }) => id === result.connected)
  const linked = useQuery(linkedSignInsQuery).data?.identities.find(({ provider }) => provider === result.linked)
  return (
    <>
      {result.error && (
        <Notice tone="error" onClose={onDismiss}>
          {returnError(result.error)}
        </Notice>
      )}
      {connected && (
        <Notice tone="success" onClose={onDismiss}>
          {connected.integration.name} is connected{connected.accountName ? ` as ${connected.accountName}` : ''}.
        </Notice>
      )}
      {linked && (
        <Notice tone="success" onClose={onDismiss}>
          You can now sign in with {linked.name}.
        </Notice>
      )}
      <LinkedSignIns />
      <ConnectionList
        owner="personal"
        canManage
        title="Services"
        description="Accounts Sprout can use for you. Nobody else can see or use them, and they work in all your workspaces."
      />
      <RecordedActions scope="mine" />
    </>
  )
}
