import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { focusFirstField } from '@/components/connections/focus-first-field'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { InlineError } from '@/components/ui/error-state'
import { SearchField } from '@/components/ui/search-field/search-field'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type ThemeExtension, extensionsQuery, themeFileQuery } from '@/lib/open-vsx'
import { useSetTheme } from '@/lib/sync'
import styles from './discover-themes.module.css'
import { ThemeCard } from './theme-card'
import cardStyles from './theme-card.module.css'

const ALLOWED_KEY = 'sprout.open-vsx-allowed'
const TYPING_PAUSE = 200
/** Each theme is a file of its own, so they are loaded a part at a time. */
const PAGE = 24
/** Some extensions have dozens of themes. The rest of them come after everyone else's. */
const NEXT_TO_EACH_OTHER = 4

const themesOf = (extensions: ThemeExtension[] = []) => {
  const all = extensions.map(({ name, themes }) => themes.map((file) => ({ file, text: `${name} ${file.name}`.toLowerCase() })))
  return [...all.flatMap((themes) => themes.slice(0, NEXT_TO_EACH_OTHER)), ...all.flatMap((themes) => themes.slice(NEXT_TO_EACH_OTHER))]
}

/** Themes that others made: the most popular ones, or what is searched for. Stays open, to try one after the other. */
export function DiscoverThemes({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [text, setText] = useState('')
  const [isAllowed, setAllowed] = useState(() => window.localStorage.getItem(ALLOWED_KEY) === '1')
  const client = useQueryClient()
  // Ahead of time, so that the dialog opens with something in it.
  useEffect(() => {
    if (!isAllowed) return
    void client.fetchQuery(extensionsQuery('')).then(
      (popular) => themesOf(popular).slice(0, PAGE).forEach(({ file }) => void client.prefetchQuery(themeFileQuery(file))),
      () => {},
    )
  }, [client, isAllowed])
  const setOpen = (next: boolean) => {
    if (!next) setText('')
    onOpenChange(next)
  }
  if (!isAllowed)
    return (
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Load themes from Open VSX?"
        description="Your browser will connect to open-vsx.org, a public registry of extensions, whenever you open these settings. It can see your IP address."
        confirmLabel="Allow"
        isPrimary
        onConfirm={() => {
          window.localStorage.setItem(ALLOWED_KEY, '1')
          setAllowed(true)
        }}
      />
    )
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        title="Discover more themes"
        className={styles.dialog}
        aria-describedby={undefined}
        onOpenAutoFocus={focusFirstField}
        onEscapeKeyDown={(event) => {
          if (text === '') return
          event.preventDefault()
          setText('')
        }}
      >
        <div className={styles.search}>
          <SearchField label="Search themes" placeholder="Search themes" value={text} onValueChange={setText} />
        </div>
        <Results text={text.trim().toLowerCase()} />
      </DialogContent>
    </Dialog>
  )
}

function Results({ text }: { text: string }) {
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(PAGE)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.scrollTo(0, 0)
    setShown(PAGE)
    const timer = window.setTimeout(() => setSearch(text), text ? TYPING_PAUSE : 0)
    return () => window.clearTimeout(timer)
  }, [text])

  const popular = useQuery(extensionsQuery(''))
  const found = useQuery({ ...extensionsQuery(search), enabled: search !== '' })
  /** What is here already shows at once, and what the search finds comes after it. */
  const files = useMemo(() => {
    const here = themesOf(popular.data).filter((theme) => theme.text.includes(text))
    const more = text !== '' && text === search ? themesOf(found.data) : []
    return [...new Map([...here, ...more].map(({ file }) => [file.id, file])).values()]
  }, [popular.data, found.data, text, search])

  const { mutate } = useSetTheme()
  const themes = useQueries({ queries: files.slice(0, shown).map(themeFileQuery) })
  const loadMore = useCallback((node: HTMLElement | null) => {
    if (!node) return
    const observer = new IntersectionObserver(([{ isIntersecting }]) => isIntersecting && setShown((count) => count + PAGE))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const asked = text === '' ? popular : found
  const isLoading = asked.isPending || text !== search
  return (
    <div ref={list} className={styles.results}>
      <div className={cardStyles.grid}>
        {themes.map(({ data, isError, refetch }, index) => {
          const { id, name } = files[index]
          if (data) return <ThemeCard key={id} theme={data} onChoose={mutate} isImport />
          if (isError) return <InlineError key={id} onRetry={() => void refetch()}>{`${name} could not be loaded.`}</InlineError>
          return <SkeletonBlock key={id} label={`Loading ${name}`} className={cardStyles.loading} />
        })}
        {files.length === 0 && isLoading && Array.from({ length: 12 }, (_, index) => <SkeletonBlock key={index} label="Loading themes" className={cardStyles.loading} />)}
      </div>
      {files.length > shown && <div key={shown} ref={loadMore} className={styles.more} />}
      {asked.isError ? (
        <InlineError onRetry={() => void asked.refetch()}>Themes could not be loaded.</InlineError>
      ) : (
        files.length === 0 &&
        !isLoading && (
          <p role="status" className={styles.empty}>
            No themes found for “{text}”.
          </p>
        )
      )}
    </div>
  )
}
