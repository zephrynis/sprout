import { createStore } from '@/lib/store'

/** A colour theme in the format of Visual Studio Code, or one of Sprout's own. */
export interface Theme {
  /** Also names it for the code viewer, which keeps what it once loaded under a name. */
  id: string
  name: string
  type: 'dark' | 'light'
  /** By VS Code's names, such as `editor.background`. Missing for Sprout's own, whose colours are in the stylesheets. */
  colors?: Record<string, string>
  /** How code is coloured. */
  tokenColors?: { scope?: string | string[]; settings: object }[]
}

/** The colours of a theme as its file has them. */
export interface ThemeContents {
  colors?: object
  tokenColors?: string | { scope?: unknown; settings?: { fontStyle?: unknown } }[]
}

const onlyText = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** Anyone can publish a theme, and the code viewer writes its colours into a stylesheet as they are. */
const onlyColors = (values: object = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'string' && /^#[\da-f]{3,8}$/i.test(value)))

/** What the API accepts of them. */
export const cleanTheme = ({ colors, tokenColors }: ThemeContents): Required<Pick<Theme, 'colors' | 'tokenColors'>> => ({
  colors: onlyColors(colors),
  tokenColors: (Array.isArray(tokenColors) ? tokenColors : []).map(({ scope, settings }) => ({
    scope: Array.isArray(scope) ? scope.filter((name) => typeof name === 'string') : onlyText(scope),
    settings: { ...onlyColors(settings), fontStyle: onlyText(settings?.fontStyle) },
  })),
})

export const SPROUT_DARK: Theme = { id: 'sprout-dark', name: 'Sprout Dark', type: 'dark' }
export const SPROUT_LIGHT: Theme = { id: 'sprout-light', name: 'Sprout Light', type: 'light' }

type Rgb = readonly number[]

const WHITE: Rgb = [255, 255, 255]
const BLACK: Rgb = [0, 0, 0]

const mix = (from: Rgb, to: Rgb, amount: number): Rgb => from.map((channel, index) => channel + (to[index] - channel) * amount)
const hex = (color: Rgb) => `#${color.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`

function luminance(color: Rgb) {
  const [r, g, b] = color.map((channel) => (channel <= 10.31 ? channel / 3294.6 : ((channel / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** From 1 to 21, as WCAG counts it. */
export function contrast(a: Rgb, b: Rgb) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

/** Reads #rgb, #rgba, #rrggbb and #rrggbbaa. What shines through is `under`. */
export function parseColor(value: unknown, under: Rgb): Rgb | undefined {
  const digits = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(String(value))?.[1]
  if (!digits) return undefined
  const pairs = digits.length < 6 ? [...digits].map((digit) => digit + digit) : digits.match(/../g)!
  const [r, g, b, alpha = 255] = pairs.map((pair) => parseInt(pair, 16))
  return mix(under, [r, g, b], alpha / 255)
}

/** The colour itself if it can be read on all of these, or else the nearest shade of it that can. */
function readable(color: Rgb, on: Rgb[], atLeast: number) {
  const lowest = (candidate: Rgb) => Math.min(...on.map((surface) => contrast(candidate, surface)))
  const end = lowest(WHITE) > lowest(BLACK) ? WHITE : BLACK
  let shade = color
  for (let step = 1; step <= 20 && lowest(shade) < atLeast; step++) shade = mix(color, end, step / 20)
  return shade
}

/** How far each colour is from the surface towards the text. The same steps as in Sprout's own themes. */
const STEPS = {
  dark: { raised: 0.027, muted: 0.054, line: 0.095, faint: 0.05, strong: 0.18, track: 0.2, secondary: 0.77, quiet: 0.64 },
  light: { raised: 0, muted: 0.035, line: 0.08, faint: 0.045, strong: 0.16, track: 0.13, secondary: 0.76, quiet: 0.64 },
}

/** Sprout's design tokens for a theme. Themes leave out or fade colours as they like, so what is read has to stay readable. */
export function themeVariables({ type, colors = {} }: Theme): Record<string, string> {
  const steps = STEPS[type]
  const surface = parseColor(colors['editor.background'], type === 'dark' ? BLACK : WHITE) ?? (type === 'dark' ? [30, 30, 30] : WHITE)
  const pick = (...names: string[]) => {
    for (const name of names) {
      const color = parseColor(colors[name], surface)
      if (color) return color
    }
  }
  const base = pick('foreground', 'editor.foreground') ?? (type === 'dark' ? [204, 204, 204] : [59, 59, 59])
  const step = (amount: number) => mix(surface, base, amount)
  const muted = step(steps.muted)
  // Some themes put a dark sidebar beside a light editor. The same text is on both here.
  const sidebar = pick('sideBar.background')
  const text = readable(base, [surface, muted], 7)
  const background = sidebar && contrast(text, sidebar) >= 6 ? sidebar : mix(surface, base, steps.muted / 2)
  const surfaces = [background, surface, muted]
  const legible = (color: Rgb) => readable(color, surfaces, 4.5)

  // Buttons are grey in many themes, while something else has the colour they are known for.
  const accents = ['button.background', 'activityBarBadge.background', 'textLink.foreground', 'focusBorder', 'terminal.ansiBlue']
  const colorful = accents.map((name) => pick(name)).find((color) => color && Math.max(...color) - Math.min(...color) > 50 && contrast(color, surface) > 1.5)
  const link = legible(pick('textLink.foreground') ?? colorful ?? pick('terminal.ansiBlue') ?? base)
  const accent = readable(colorful ?? link, [surface], 3)
  const onAccent = [pick('button.foreground') ?? WHITE, WHITE, BLACK].find((color) => contrast(color, accent) >= 4.5)!
  const green = legible(pick('terminal.ansiGreen', 'gitDecoration.addedResourceForeground') ?? (type === 'dark' ? [87, 204, 120] : [20, 130, 60]))
  const amber = legible(pick('terminal.ansiYellow', 'editorWarning.foreground') ?? (type === 'dark' ? [240, 190, 80] : [165, 100, 0]))
  const red = legible(pick('terminal.ansiRed', 'editorError.foreground') ?? (type === 'dark' ? [250, 110, 105] : [200, 40, 40]))

  const variables: Record<string, Rgb> = {
    '--background': background,
    '--surface': surface,
    '--surface-raised': step(steps.raised),
    '--surface-muted': muted,
    '--foreground': text,
    '--text-secondary': legible(mix(surface, text, steps.secondary)),
    '--text-muted': legible(mix(surface, text, steps.quiet)),
    '--border': step(steps.line),
    '--border-subtle': step(steps.faint),
    '--border-strong': step(steps.strong),
    '--link-accent': link,
    '--accent': accent,
    '--accent-strong': mix(accent, text, 0.15),
    '--accent-subtle': mix(surface, accent, 0.2),
    '--accent-foreground': onAccent,
    '--control-on': accent,
    '--control-fill': accent,
    '--control-glyph': onAccent,
    '--control-thumb-on': onAccent,
    '--control-track': step(steps.track),
    '--control-track-hover': step(steps.track + 0.05),
    '--v2-green': green,
    '--v2-amber': amber,
    '--v2-red': red,
    '--status-started': amber,
    '--status-done': green,
  }
  return Object.fromEntries(Object.entries(variables).map(([name, color]) => [name, hex(color)]))
}

/** public/theme.js reads this too. */
const KEY = 'sprout.theme'

function savedTheme() {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? 'null') as { theme: Theme } | null)?.theme ?? SPROUT_DARK
  } catch {
    return SPROUT_DARK
  }
}

/** The theme on the page. */
export const currentTheme = createStore(SPROUT_DARK)

function show(theme: Theme) {
  const root = document.documentElement
  for (const name of [...root.style]) if (name.startsWith('--')) root.style.removeProperty(name)
  const vars = theme.colors ? themeVariables(theme) : {}
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value)
  root.dataset.theme = theme.type
  // Sprout's own accent only applies where no other is named.
  if (theme.colors) root.dataset.accent = 'theme'
  else delete root.dataset.accent
  currentTheme.set(theme)
  return vars
}

/** Also keeps it in this browser, for what shows before the account's preferences are there, such as signing in. */
export function showTheme(theme: Theme) {
  const vars = show(theme)
  try {
    localStorage.setItem(KEY, JSON.stringify({ theme, vars }))
  } catch {
    // Then the page starts in the default one.
  }
}

/** The browser's bar above the page, or the title bar of an installed app. index.html says which colour it takes. */
function colorBar() {
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = getComputedStyle(document.documentElement).getPropertyValue(meta.dataset.color!)
  }
}

/** Shows what this browser had last. In the background it follows the other tabs, and otherwise the account. */
export function startTheme() {
  currentTheme.subscribe(colorBar)
  show(savedTheme())
  window.addEventListener('storage', ({ key }) => {
    if (key === KEY && document.hidden) show(savedTheme())
  })
}
