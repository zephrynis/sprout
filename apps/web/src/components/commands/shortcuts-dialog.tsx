import { Fragment } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import { Keycaps } from '@/components/ui/keys'
import { SHORTCUTS } from '@/lib/shortcuts'
import styles from './shortcuts-dialog.module.css'

const ALL = Object.values(SHORTCUTS)
const GROUPS = [...new Set(ALL.map(({ group }) => group))].map((group) => ({ group, shortcuts: ALL.filter((one) => one.group === group) }))

/** Not its close button, which would be the first to take it. */
function focusSelf(event: Event) {
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).focus()
}

/** Every shortcut there is, by where it works. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Keyboard shortcuts" className={styles.dialog} onOpenAutoFocus={focusSelf}>
        <div className={styles.groups}>
          {GROUPS.map(({ group, shortcuts }) => (
            <section key={group} className={styles.group}>
              <h3 className={styles.heading}>{group}</h3>
              <dl className={styles.list}>
                {shortcuts.map(({ label, keys }) => (
                  <Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {keys.map((one) => (
                        <Keycaps key={one} keys={one} isHint={false} />
                      ))}
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
