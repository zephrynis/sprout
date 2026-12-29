import { AlertCircleIcon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Icon } from '@/components/ui/lib/icons'
import { type Toast, dismissToast, useToasts } from '@/lib/toasts'
import styles from './toasts.module.css'

const SHOWN_FOR = 8000
const NOTE_SHOWN_FOR = 4000

function ToastCard({ toast }: { toast: Toast }) {
  const [isHeld, setIsHeld] = useState(false)
  const shownFor = toast.isFailure || toast.action ? SHOWN_FOR : NOTE_SHOWN_FOR
  useEffect(() => {
    if (isHeld) return
    const timeout = setTimeout(() => dismissToast(toast.id), shownFor)
    return () => clearTimeout(timeout)
  }, [isHeld, toast.id, shownFor])
  return (
    <motion.li
      className={styles.toast}
      role={toast.isFailure ? 'alert' : undefined}
      data-failure={toast.isFailure || undefined}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      // Otherwise an open dialog takes this for a press outside it, and closes.
      onClick={(event) => event.stopPropagation()}
      onPointerEnter={() => setIsHeld(true)}
      onPointerLeave={() => setIsHeld(false)}
      onFocus={() => setIsHeld(true)}
      onBlur={() => setIsHeld(false)}
    >
      {toast.isFailure && <Icon icon={AlertCircleIcon} size={16} className={styles.icon} />}
      <span className={styles.text}>{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            dismissToast(toast.id)
            toast.action?.run()
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className={styles.close} aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>
        <Icon icon={Cancel01Icon} size={16} />
      </button>
    </motion.li>
  )
}

/** Short messages over the page. See `showFailure` and `showNote`. */
export function Toasts() {
  const toasts = useToasts()
  return (
    <ul className={styles.toasts} aria-live="polite" aria-label="Messages">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} />
        ))}
      </AnimatePresence>
    </ul>
  )
}
