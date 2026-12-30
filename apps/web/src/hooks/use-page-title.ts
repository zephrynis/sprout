import { useEffect } from 'react'

const NAME = 'Sprout'

/** Names the browser tab after the page, for as long as it is shown. The window of an installed app has Sprout's name already. */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return
    document.title = matchMedia('(display-mode: standalone)').matches ? title : `${title} · ${NAME}`
    return () => {
      document.title = NAME
    }
  }, [title])
}
