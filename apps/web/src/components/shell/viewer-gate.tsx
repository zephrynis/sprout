import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { sessionQuery } from '@/lib/api/queries'
import type { Doubt } from '@/lib/viewer-change'
import styles from './standalone.module.css'

/**
 * Takes the whole page away, with its dialogs and shortcuts, while someone else may be signed in. Hiding it
 * would not do: what is pressed there would be done under the other name.
 */
export function ViewerGate({ doubt, children }: { doubt: Doubt; children: ReactNode }) {
  const isUnsure = useSyncExternalStore(doubt.subscribe, doubt.get, doubt.get)
  return isUnsure ? <CheckingViewer /> : children
}

/** The page that would ask who is signed in is gone, so this does. `viewer-change.ts` acts on the answer. */
export const askAgainQuery = { ...sessionQuery, refetchInterval: 5_000 }

function CheckingViewer() {
  useQuery(askAgainQuery)
  return (
    <div className={styles.page}>
      <div role="status" className="flex flex-col gap-2 p-6 text-center">
        <p className="text-sm font-medium">Checking who is signed in</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          This may have changed in another tab. The page comes back once Sprout can be reached.
        </p>
      </div>
    </div>
  )
}
