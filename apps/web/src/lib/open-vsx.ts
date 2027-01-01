/** Finds themes on Open VSX, the open registry of extensions for Visual Studio Code. */
import { queryOptions } from '@tanstack/react-query'
import { type Theme, type ThemeContents, cleanTheme, contrast, parseColor } from '@/lib/theme'

const REGISTRY = 'https://open-vsx.org'
/** The list waits for every extension in it. */
const PATIENCE = 8000

/** A theme inside an extension, before its colours are loaded. */
export interface ThemeFile extends Pick<Theme, 'id' | 'name' | 'type'> {
  url: string
}

export interface ThemeExtension {
  id: string
  name: string
  themes: ThemeFile[]
}

interface Found {
  namespace: string
  name: string
  version: string
  displayName?: string
}

interface Manifest {
  contributes?: { themes?: { label?: unknown; uiTheme?: string; path: string }[] }
}

/** The JSON that VS Code accepts: with comments, and commas after the last item. */
export function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Then it has some of that in it, which takes longer to read. What is left open goes on to the end: looking for each end anew could take minutes.
  }
  const string = String.raw`("(?:\\[^]?|[^"\\])*(?:"|$))`
  return JSON.parse(
    text
      .replace(/^\uFEFF/, '')
      .replace(new RegExp(String.raw`${string}|//[^\n]*|/\*[^]*?(?:\*/|$)`, 'g'), (_, kept?: string) => kept ?? '')
      .replace(new RegExp(String.raw`${string}|,(?=\s*[}\]])`, 'g'), (_, kept?: string) => kept ?? ''),
  )
}

async function read(url: string, signal?: AbortSignal) {
  const patience = AbortSignal.timeout(PATIENCE)
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, patience]) : patience })
  if (!response.ok) throw new Error(`Open VSX answered ${response.status}`)
  return parseJsonc(await response.text())
}

async function themesOf({ namespace, name, version }: Found, signal?: AbortSignal): Promise<ThemeFile[]> {
  const folder = `${REGISTRY}/vscode/unpkg/${namespace}/${name}/${version}/extension`
  const manifest = (await read(`${folder}/package.json`, signal)) as Manifest
  return (manifest.contributes?.themes ?? [])
    // The others are in TextMate's older format, which has no colours for an interface.
    .filter(({ path }) => /\.jsonc?$/i.test(path))
    .map(({ label, uiTheme, path }) => ({
      id: `${namespace}.${name}@${version}/${path}`,
      // A name in several languages is only a key here, such as %theme.dark%.
      name: typeof label === 'string' && /^[^%]/.test(label) ? label : path.replace(/^.*\/|\.jsonc?$/gi, ''),
      type: uiTheme === 'vs' || uiTheme === 'hc-light' ? 'light' : 'dark',
      url: `${folder}/${path}`,
    }))
}

/** Extensions with colour themes, or the most popular ones if there is nothing to search for. Those with only icons are in the same category, and are left out. */
export async function searchExtensions(search: string, signal?: AbortSignal): Promise<ThemeExtension[]> {
  const params = new URLSearchParams({ category: 'Themes', ...(search ? { query: search, size: '20' } : { sortBy: 'downloadCount', sortOrder: 'desc', size: '60' }) })
  const { extensions } = (await read(`${REGISTRY}/api/-/search?${params}`, signal)) as { extensions: Found[] }
  // Those of VS Code itself are listed, but their files are not served.
  const readable = extensions.filter(({ namespace }) => namespace !== 'vscode')
  const answers = await Promise.allSettled(
    readable.map(async (extension) => ({
      id: `${extension.namespace}.${extension.name}`,
      name: extension.displayName ?? extension.name,
      themes: await themesOf(extension, signal),
    })),
  )
  // One that cannot be read is left out. If that is all of them, the fault is not theirs.
  if (answers.length > 0 && answers.every(({ status }) => status === 'rejected')) throw new Error('Open VSX could not be read')
  return answers.flatMap((answer) => (answer.status === 'fulfilled' && answer.value.themes.length > 0 ? answer.value : []))
}

/** A theme may build on another file of its extension. */
async function readTheme(url: string, signal?: AbortSignal, depth = 0): Promise<ReturnType<typeof cleanTheme>> {
  const contents = (await read(url, signal)) as ThemeContents & { include?: string }
  const own = cleanTheme(contents)
  if (!contents.include || depth === 5) return own
  const base = await readTheme(`${url.slice(0, url.lastIndexOf('/'))}/${contents.include}`, signal, depth + 1)
  return { colors: { ...base.colors, ...own.colors }, tokenColors: [...base.tokenColors, ...own.tokenColors] }
}

export async function loadTheme({ id, name, type, url }: ThemeFile, signal?: AbortSignal): Promise<Theme> {
  const contents = await readTheme(url, signal)
  const [black, white] = [[0, 0, 0], [255, 255, 255]]
  // Some light themes say that they are dark.
  const background = parseColor(contents.colors['editor.background'], type === 'dark' ? black : white)
  if (background) type = contrast(background, black) > contrast(background, white) ? 'light' : 'dark'
  return { id, name, type, ...contents }
}

export const extensionsQuery = (search: string) =>
  queryOptions({
    queryKey: ['open-vsx', 'search', search],
    queryFn: ({ signal }) => searchExtensions(search, signal),
    staleTime: Infinity,
    networkMode: 'always',
  })

/** Files of a published version never change. */
export const themeFileQuery = (file: ThemeFile) =>
  queryOptions({
    queryKey: ['open-vsx', 'theme', file.id],
    queryFn: ({ signal }) => loadTheme(file, signal),
    staleTime: Infinity,
    networkMode: 'always',
  })
