import { Tick02Icon } from '@hugeicons/core-free-icons'
import { type CSSProperties, memo } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { useStore } from '@/lib/store'
import type { useSetTheme } from '@/lib/sync'
import { type Theme, currentTheme, themeVariables } from '@/lib/theme'
import styles from './theme-card.module.css'

/** Shows a theme everywhere as soon as it is pressed. */
export const ThemeCard = memo(function ThemeCard({ theme, onChoose, isImport = false }: { theme: Theme; onChoose: ReturnType<typeof useSetTheme>['mutate']; isImport?: boolean }) {
  const isChosen = useStore(currentTheme, ({ id }) => id === theme.id)
  return (
    <button
      type="button"
      className={styles.card}
      aria-pressed={isChosen}
      data-chosen={isChosen || undefined}
      onClick={() => onChoose({ theme, ...(isImport && { importedTheme: theme }) })}
    >
      <ThemePreview theme={theme} />
      <span className={styles.name}>
        <span title={theme.name}>{theme.name}</span>
        {isChosen && <Icon icon={Tick02Icon} size={16} />}
      </span>
    </button>
  )
})

/** Sprout in small, in the colours of a theme. */
const ThemePreview = memo(function ThemePreview({ theme }: { theme: Theme }) {
  return (
    <span className={styles.preview} data-sprout={theme.colors ? undefined : theme.type} style={theme.colors && (themeVariables(theme) as CSSProperties)} aria-hidden="true">
      <span className={styles.sidebar}>
        <i />
        <i />
        <i />
      </span>
      <span className={styles.panel}>
        <b />
        <i data-status="started" />
        <i data-status="done" />
        <i />
      </span>
    </span>
  )
})
