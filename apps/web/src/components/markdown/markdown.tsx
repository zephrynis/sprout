import { createContext, memo, useContext, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Member } from '@/lib/api/client'
import styles from './markdown.module.css'

/** As much of a parsed text as is needed here. */
interface Node {
  type: string
  value?: string
  children?: Node[]
  /** The element to make of it. */
  data?: { hName: string; hProperties: Record<string, string> }
}

/** Splits up text, but not code. Parts at odd places are what `separator` captured, and become what `replace` makes of them. */
function splitText(separator: RegExp, replace: (part: string) => Node[]) {
  const visit = (node: Node) => {
    node.children = node.children?.flatMap((child) => {
      if (child.type !== 'text' || !child.value) {
        visit(child)
        return child
      }
      return child.value.split(separator).flatMap((value, index) => (index % 2 === 1 ? replace(value) : value ? { type: 'text', value } : []))
    })
  }
  return visit
}

/** Shows a line break wherever one was typed. Markdown by itself only does so after two spaces. */
const remarkLineBreaks = () => splitText(/(\n)/, () => [{ type: 'break' }])

/** The same ones that the API notifies people of, in its `mentions.ts`. */
const MENTION = /(?<![a-z0-9@/])(@[a-z0-9][a-z0-9._-]{2,39})(?![a-z0-9._-]|[/@][a-z0-9])/i

function remarkMentions(members: Member[]) {
  const names = new Map(members.map(({ username, name }) => [username, name]))
  return splitText(MENTION, (value) => {
    let username = value.slice(1).toLowerCase()
    while (!names.has(username) && /[._-]$/.test(username)) username = username.slice(0, -1)
    const name = names.get(username)
    if (!name) return [{ type: 'text', value }]
    const end = 1 + username.length
    return [
      { type: 'mention', data: { hName: 'span', hProperties: { className: styles.mention, title: name } }, children: [{ type: 'text', value: value.slice(0, end) }] },
      { type: 'text', value: value.slice(end) },
    ]
  })
}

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

function componentsFor(base: string | null, links: boolean): Components {
  const link = (address: string | undefined, content: React.ReactNode) => {
    const href = links ? safeAddress(address, base) : null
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
  links = true,
  members,
  className,
}: {
  children: string
  /** The page that links are relative to. Without one, only links with a full address can be opened. */
  base?: string | null
  /** Keeps single line breaks, for text that was written in Sprout or by an agent. */
  breaks?: boolean
  /** Off for text that nobody answers for: what would be a link is only its words. */
  links?: boolean
  /** Marks where these are mentioned. */
  members?: Member[]
  className?: string
}) {
  const content = useMemo(() => {
    const text = children.replace(/\r\n?/g, '\n')
    if (isHostile(text)) return null
    try {
      // Called rather than rendered, so that text it fails on does not take the page down with it.
      // Addresses are checked above, where each is used.
      return ReactMarkdown({ children: text, remarkPlugins: [remarkGfm, ...(breaks ? [remarkLineBreaks] : []), ...(members ? [() => remarkMentions(members)] : [])], skipHtml: true, components: componentsFor(base, links), urlTransform: (url) => url })
    } catch {
      return null
    }
  }, [children, base, breaks, links, members])
  return <div className={[styles.markdown, className].filter(Boolean).join(' ')}>{content ?? <p className={styles.asWritten}>{children}</p>}</div>
})
