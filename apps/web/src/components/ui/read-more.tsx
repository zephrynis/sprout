import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import styles from './read-more.module.css'

/** Leaves alone what would only get a line or two shorter. The cut itself is in the styles. */
const LONGEST = 160

/** Shows the start of something long, with a button for the rest. */
export function ReadMore({ action, children }: { /** Goes beside the button. */ action?: ReactNode; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null)
  const [isLong, setIsLong] = useState(false)
  const [isOpen, setIsOpen] = useState(false)

  useLayoutEffect(() => {
    const element = content.current!
    const measure = () => setIsLong(element.offsetHeight > LONGEST)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div className={styles.root}>
      <div
        className={styles.window}
        data-cut={(isLong && !isOpen) || undefined}
        // Tab can reach a link in the part that is cut off.
        onFocus={(event) => event.target.matches(':focus-visible') && setIsOpen(true)}
      >
        <div ref={content}>{children}</div>
      </div>
      <div className={styles.actions}>
        {isLong && (
          <button type="button" className={styles.toggle} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
            {isOpen ? 'Show less' : 'Show more'}
          </button>
        )}
        {action}
      </div>
    </div>
  )
}
