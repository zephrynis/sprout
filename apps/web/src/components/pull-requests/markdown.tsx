import { useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import styles from './markdown.module.css'

const PLUGINS = [remarkGfm]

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

/**
 * Text written at a code host, by anyone who could open a pull request there. HTML in it is left
 * out, and pictures become links: loading one would tell its server who is reading.
 */
export function Markdown({ children, base, className }: { children: string; base: string | null; className?: string }) {
  const components = useMemo<Components>(() => {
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
      a: ({ href, children: content }) => link(href, content),
      img: ({ src, alt }) => link(typeof src === 'string' ? src : undefined, `Image: ${alt || 'no description'}`),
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
  }, [base])
  return (
    <div className={[styles.markdown, className].filter(Boolean).join(' ')}>
      {/* Addresses are checked above, where each is used. */}
      <ReactMarkdown remarkPlugins={PLUGINS} skipHtml components={components} urlTransform={(url) => url}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
