/** Who was signed in when this browser last heard, so that a page can show their copy before it hears again. */
import type { Session } from '@/lib/api/client'

const KEY = 'sprout.session'

export type LastSession = ReturnType<typeof createLastSession>

/** `storage` is asked for each time, as a browser may refuse to hand it out. */
export function createLastSession(storage: () => Storage) {
  const attempt = <T>(run: (storage: Storage) => T) => {
    try {
      return run(storage())
    } catch {
      return null
    }
  }
  return {
    recall: () =>
      attempt((storage): Session | null => {
        const session = JSON.parse(storage.getItem(KEY) ?? 'null') as Session | null
        return typeof session?.user?.id === 'string' && typeof session.workspace?.id === 'string' ? session : null
      }),
    remember: (session: Session) => void attempt((storage) => storage.setItem(KEY, JSON.stringify(session))),
    forget: () => void attempt((storage) => storage.removeItem(KEY)),
  }
}
