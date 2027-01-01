import catppuccinLatte from '@shikijs/themes/catppuccin-latte'
import catppuccinMocha from '@shikijs/themes/catppuccin-mocha'
import githubDark from '@shikijs/themes/github-dark-high-contrast'
import githubLight from '@shikijs/themes/github-light-high-contrast'
import gruvboxDark from '@shikijs/themes/gruvbox-dark-medium'
import gruvboxLight from '@shikijs/themes/gruvbox-light-medium'
import horizonBright from '@shikijs/themes/horizon-bright'
import nightOwl from '@shikijs/themes/night-owl'
import nord from '@shikijs/themes/nord'
import red from '@shikijs/themes/red'
import solarizedDark from '@shikijs/themes/solarized-dark'
import solarizedLight from '@shikijs/themes/solarized-light'
import { SPROUT_DARK, SPROUT_LIGHT, type Theme, type ThemeContents, cleanTheme } from '@/lib/theme'

const bundled = ({ name, displayName, type, colors, tokenColors }: typeof nord): Theme => ({
  id: name!,
  name: displayName ?? name!,
  type: type === 'light' ? 'light' : 'dark',
  ...cleanTheme({ colors, tokenColors } as ThemeContents),
})

/** One of Sprout's own, for looks that no well-known theme has. Code is coloured as in GitHub's, which can be read on any of them. */
const palette = (name: string, type: Theme['type'], [surface, sidebar, text, accent]: string[]): Theme => ({
  id: `sprout-${name.toLowerCase()}`,
  name,
  type,
  colors: {
    'editor.background': surface,
    'editor.foreground': text,
    'sideBar.background': sidebar,
    foreground: text,
    'button.background': accent,
    'textLink.foreground': accent,
  },
  tokenColors: bundled(type === 'dark' ? githubDark : githubLight).tokenColors,
})

/** Themes that come with Sprout, each with a look of its own. Large, so only the page to choose one loads them. */
export const BUNDLED_THEMES: Theme[] = [
  SPROUT_DARK,
  palette('AMOLED', 'dark', ['#000000', '#000000', '#ededed', '#1f6feb']),
  { ...bundled(githubDark), name: 'High Contrast' },
  bundled(gruvboxDark),
  palette('Espresso', 'dark', ['#2b1f18', '#231811', '#eee0d3', '#e0965a']),
  bundled(red),
  palette('Plum', 'dark', ['#311a3d', '#271331', '#f1e2f6', '#e879c7']),
  bundled(catppuccinMocha),
  bundled(nightOwl),
  bundled(nord),
  bundled(solarizedDark),
  palette('Forest', 'dark', ['#152a1f', '#0f2118', '#dcebdf', '#7cc48a']),
  SPROUT_LIGHT,
  { ...bundled(githubLight), name: 'High Contrast' },
  bundled(solarizedLight),
  bundled(gruvboxLight),
  bundled(horizonBright),
  palette('Lavender', 'light', ['#f6f1ff', '#ebe2fd', '#33264d', '#7c4ddb']),
  bundled(catppuccinLatte),
  palette('Sky', 'light', ['#eff7ff', '#dcecfc', '#16324d', '#1673c9']),
  palette('Mint', 'light', ['#eefaf2', '#daf1e2', '#17382a', '#14804f']),
]
