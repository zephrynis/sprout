import { useState, type ReactNode } from 'react'
import { focusFirstField } from '@/components/connections/focus-first-field'
import { Dialog, DialogContent } from '@/components/ui/dialog/dialog'
import formStyles from '@/components/ui/form-dialog.module.css'
import { SearchField } from '@/components/ui/search-field/search-field'
import styles from './pick-dialog.module.css'

export interface PickItem {
  id: string
  /** Its key or number, shown before the title. */
  name: string
  title: string
  icon: ReactNode
}

const SHOWN = 50

/** Finds one thing by typing part of it, and picks it. */
export function PickDialog({
  open,
  onClose,
  title,
  description,
  placeholder,
  items,
  error,
  onPick,
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  placeholder: string
  /** Undefined while loading. */
  items: PickItem[] | undefined
  error?: string | null
  onPick: (id: string) => void
}) {
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const found = (items ?? []).filter((item) => `${item.name} ${item.title}`.toLowerCase().includes(needle)).slice(0, SHOWN)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setSearch('')
        onClose()
      }}
    >
      <DialogContent className={formStyles.dialog} onOpenAutoFocus={focusFirstField} title={title} description={description}>
        <div className={formStyles.form}>
          <div className={styles.search}>
            <SearchField label={placeholder} placeholder={placeholder} value={search} onValueChange={setSearch} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <ul className={styles.items}>
            {found.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => onPick(item.id)}>
                  {item.icon}
                  <span className={styles.name}>{item.name}</span>
                  <span className={styles.title}>{item.title}</span>
                </button>
              </li>
            ))}
            {found.length === 0 && <li className={styles.empty}>{items === undefined ? 'Loading…' : 'Nothing matches.'}</li>}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  )
}
