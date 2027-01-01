import { createContext, memo, useContext, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Member } from '@/lib/api/client'
import { readFileAddress, safeAddress } from './addresses'
import { isHostile } from './is-hostile'
import styles from './markdown.module.css'
import { CanOpenFiles, FileMedia } from './media'
import mediaStyles from './media.module.css'
import { MENTION, namesOf, readMention } from './mentions'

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

function remarkMentions(members: Member[]) {
  const names = namesOf(members)
  return splitText(MENTION, (value) => {
    const mention = readMention(value, names)
    if (!mention) return [{ type: 'text', value }]
    const { name, length: end } = mention
    return [
      { type: 'mention', data: { hName: 'span', hProperties: { className: styles.mention, title: name } }, children: [{ type: 'text', value: value.slice(0, end) }] },
      { type: 'text', value: value.slice(end) },
    ]
  })
}

const InsideLink = createContext(false)

function componentsFor(base: string | null): Components {
  const isFile = (address: string | undefined) => base === null && address !== undefined && readFileAddress(address) !== null
  function Link({ to, className, children: content }: { to: string | undefined; className?: string; children: React.ReactNode }) {
    const canOpenFiles = useContext(CanOpenFiles)
    const href = isFile(to) ? canOpenFiles && to!.split('#')[0] : safeAddress(to, base)
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={className}>
        {content}
      </a>
    ) : (
      <span>{content}</span>
    )
  }
  return {
    a: ({ href, children: content }) => (
      <Link to={href}>
        <InsideLink.Provider value={true}>{content}</InsideLink.Provider>
      </Link>
    ),
    img: function Image({ src, alt }) {
      const isInLink = useContext(InsideLink)
      const canOpenFiles = useContext(CanOpenFiles)
      const address = typeof src === 'string' ? src : undefined
      const isShown = isFile(address) && canOpenFiles
      const isVideo = isFile(address) && readFileAddress(address!)!.isVideo
      const content = isShown ? <FileMedia src={address!} alt={alt ?? ''} /> : `${isVideo ? 'Video' : 'Image'}: ${alt || 'no description'}`
      // A video has controls of its own.
      if (isInLink || (isShown && isVideo)) return <span>{content}</span>
      return (
        <Link to={address} className={isShown ? mediaStyles.link : undefined}>
          {content}
        </Link>
      )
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
 * Text by people, agents or anyone who could open a pull request, none of it trusted. HTML in it is
 * left out, and pictures become links, except for those that were uploaded to an issue: loading one would tell
 * its server who is reading. What cannot be rendered is shown as it was written.
 *
 * It is not in `ui/`, which every page loads: the parser is only for pages that show such text.
 */
export const Markdown = memo(function Markdown({
  children,
  base = null,
  breaks = false,
  members,
  className,
}: {
  children: string
  /** The page that links are relative to. Without one, only links with a full address can be opened. */
  base?: string | null
  /** Keeps single line breaks, for text that was written in Sprout or by an agent. */
  breaks?: boolean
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
      return ReactMarkdown({ children: text, remarkPlugins: [remarkGfm, ...(breaks ? [remarkLineBreaks] : []), ...(members ? [() => remarkMentions(members)] : [])], skipHtml: true, components: componentsFor(base), urlTransform: (url) => url })
    } catch {
      return null
    }
  }, [children, base, breaks, members])
  return <div className={[styles.markdown, className].filter(Boolean).join(' ')}>{content ?? <p className={styles.asWritten}>{children}</p>}</div>
})
