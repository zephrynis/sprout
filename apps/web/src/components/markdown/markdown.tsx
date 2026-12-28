import { createContext, memo, useContext, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import styles from './markdown.module.css'

/** As much of a parsed text as is needed here. */
interface Node {
  type: string
  value?: string
  children?: Node[]
}

/** Shows a line break wherever one was typed. Markdown by itself only does so after two spaces. */
function remarkLineBreaks() {
  const visit = (node: Node) => {
    node.children = node.children?.flatMap((child) => {
      if (child.type !== 'text' || !child.value?.includes('\n')) {
        visit(child)
        return child
      }
      return child.value.split('\n').flatMap((value, index) => [...(index > 0 ? [{ type: 'break' }] : []), ...(value ? [{ type: 'text', value }] : [])])
    })
  }
  return visit
}

const PLUGINS = [remarkGfm]
const PLUGINS_WITH_BREAKS = [remarkGfm, remarkLineBreaks]

/** The address if it is safe to open, resolved against the host's page so that it cannot point into Sprout. */
function safeAddress(address: string | undefined, base: string | null) {
  let url: URL | null = null
  try {
    url = address ? new URL(address, base ?? undefined) : null
  } catch {
    // Not an address, so it is shown as plain text.
  }
  return url && ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null
}

const InsideLink = createContext(false)

function componentsFor(base: string | null): Components {
  const link = (address: string | undefined, content: React.ReactNode) => {
    const href = safeAddress(address, base)
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {content}
      </a>
    ) : (
      <span>{content}</span>
    )
  }
  return {
    a: ({ href, children: content }) => link(href, <InsideLink.Provider value={true}>{content}</InsideLink.Provider>),
    img: function Image({ src, alt }) {
      const label = `Image: ${alt || 'no description'}`
      return useContext(InsideLink) ? <span>{label}</span> : link(typeof src === 'string' ? src : undefined, label)
    },
    table: ({ children: content }) => (
      <div className={styles.table}>
        <table>{content}</table>
      </div>
    ),
    // The page has its own headings above these.
    h1: ({ children: content }) => <h3 data-level="1">{content}</h3>,
    h2: ({ children: content }) => <h4 data-level="2">{content}</h4>,
    h3: ({ children: content }) => <h5 data-level="3">{content}</h5>,
    h4: ({ children: content }) => <h6>{content}</h6>,
    h5: ({ children: content }) => <h6>{content}</h6>,
  }
}

/**
 * Whether a short text would become a huge page: things nested in each other without end, or a table
 * whose every row is filled up to a very wide head. Nobody writes these, except to make a page hang.
 */
function isHostile(text: string) {
  if (/^(?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t])){50}/m.test(text) || /[*_~]{100}[^\s*_~]/.test(text)) return true
  const lines = text.split('\n')
  const widest = lines.reduce((most, line) => (/^[\s|:>*+-]+$/.test(line) ? Math.max(most, line.split('|').length) : most), 0)
  return widest > 20 && widest * lines.length > 20_000
}

/**
 * Text by people, agents or anyone who could open a pull request, none of it trusted. HTML in it is
 * left out, and pictures become links: loading one would tell its server who is reading. What
 * cannot be rendered is shown as it was written.
 *
 * It is not in `ui/`, which every page loads: the parser is only for pages that show such text.
 */
export const Markdown = memo(function Markdown({
  children,
  base = null,
  breaks = false,
  className,
}: {
  children: string
  /** The page that links are relative to. Without one, only links with a full address can be opened. */
  base?: string | null
  /** Keeps single line breaks, for text that was written in Sprout or by an agent. */
  breaks?: boolean
  className?: string
}) {
  const content = useMemo(() => {
    const text = children.replace(/\r\n?/g, '\n')
    if (isHostile(text)) return null
    try {
      // Called rather than rendered, so that text it fails on does not take the page down with it.
      // Addresses are checked above, where each is used.
      return ReactMarkdown({ children: text, remarkPlugins: breaks ? PLUGINS_WITH_BREAKS : PLUGINS, skipHtml: true, components: componentsFor(base), urlTransform: (url) => url })
    } catch {
      return null
    }
  }, [children, base, breaks])
  return <div className={[styles.markdown, className].filter(Boolean).join(' ')}>{content ?? <p className={styles.asWritten}>{children}</p>}</div>
})
