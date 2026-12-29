import { useEffect } from 'react'

const NAME = 'Sprout'

/** Names the browser tab after the page, for as long as it is shown. */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return
    document.title = `${title} · ${NAME}`
    return () => {
      document.title = NAME
    }
  }, [title])
}
