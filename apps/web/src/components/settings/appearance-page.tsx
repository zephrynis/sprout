import { useState } from 'react'
import { BUNDLED_THEMES } from '@/lib/bundled-themes'
import { useImportedTheme, useSetTheme } from '@/lib/sync'
import { DiscoverThemes } from './discover-themes'
import { SettingsButton } from './settings-button'
import { Section } from './settings-layout'
import { ThemeCard } from './theme-card'
import styles from './theme-card.module.css'

export function AppearancePage() {
  const [isDiscovering, setDiscovering] = useState(false)
  const imported = useImportedTheme()
  const themes = imported ? [...BUNDLED_THEMES, imported] : BUNDLED_THEMES
  return (
    <>
      <Section title="Dark" action={<SettingsButton onClick={() => setDiscovering(true)}>Discover more themes</SettingsButton>}>
        <Themes themes={themes.filter(({ type }) => type === 'dark')} />
      </Section>
      <Section title="Light">
        <Themes themes={themes.filter(({ type }) => type === 'light')} />
      </Section>
      <DiscoverThemes open={isDiscovering} onOpenChange={setDiscovering} />
    </>
  )
}

function Themes({ themes }: { themes: typeof BUNDLED_THEMES }) {
  const { mutate } = useSetTheme()
  return (
    <div className={styles.grid}>
      {themes.map((theme) => (
        <ThemeCard key={theme.id} theme={theme} onChoose={mutate} />
      ))}
    </div>
  )
}
