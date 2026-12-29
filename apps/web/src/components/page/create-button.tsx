import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@/components/ui/button/button'
import { Icon } from '@/components/ui/lib/icons'
import { KeyHint } from '@/components/ui/keys'
import { Tooltip } from '@/components/ui/tooltip/tooltip'
import { useShortcut } from '@/lib/shortcuts'
import styles from './create-button.module.css'

/** A page's main action, such as "New issue". Only its icon in a narrow panel. While it is there, `shortcut` does the same. */
export function CreateButton({ label, shortcut, onClick }: { label: string; shortcut?: 'create'; onClick: () => void }) {
  useShortcut('create', onClick, { enabled: shortcut !== undefined })
  return (
    <>
      <span className={styles.wide}>
        <Tooltip content={shortcut ? <KeyHint id={shortcut} /> : label}>
          <Button size="sm" data-primary="" onClick={onClick}>
            <Icon icon={PlusSignIcon} size={16} />
            {label}
          </Button>
        </Tooltip>
      </span>
      <span className={styles.compact}>
        <Tooltip content={label}>
          <Button size="sm" iconOnly data-primary="" aria-label={label} onClick={onClick}>
            <Icon icon={PlusSignIcon} size={16} />
          </Button>
        </Tooltip>
      </span>
    </>
  )
}
