import { Fragment } from 'react'
import { SHORTCUTS, printed, type ShortcutId } from '@/lib/shortcuts'
import styles from './keys.module.css'

/** Keys drawn as keycaps, such as "mod+k" or "g i". Beside an action they are only a hint, and not read out. */
export function Keycaps({ keys, isHint = true }: { keys: string; isHint?: boolean }) {
  return (
    <span className={styles.keys} aria-hidden={isHint}>
      {printed(keys).map((step, index) => (
        <Fragment key={index}>
          {index > 0 && <span className={styles.then}>then</span>}
          {step.map((key) => (
            <kbd key={key} className={styles.key}>
              {key}
            </kbd>
          ))}
        </Fragment>
      ))}
    </span>
  )
}

/** The keys for an action, beside its name. */
export const Keys = ({ id }: { id: ShortcutId }) => <Keycaps keys={SHORTCUTS[id].keys[0]} />

/** What a tooltip says about a button that also has a shortcut. */
export function KeyHint({ id, children = SHORTCUTS[id].label }: { id: ShortcutId; children?: string }) {
  return (
    <span className={styles.hint}>
      {children}
      <Keys id={id} />
    </span>
  )
}
