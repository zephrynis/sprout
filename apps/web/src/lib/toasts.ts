import { createStore, useStore } from './store'

export interface Toast {
  id: number
  text: string
  isFailure: boolean
  action?: { label: string; run: () => void }
}

const MOST_SHOWN = 3
const toasts = createStore<readonly Toast[]>([])
let nextId = 0

/** The same text is never shown twice at once, and only the last note is. */
function show(toast: Omit<Toast, 'id'>) {
  const others = toasts.get().filter(({ text, isFailure }) => text !== toast.text && (isFailure || toast.isFailure))
  toasts.set([...others, { ...toast, id: nextId++ }].slice(-MOST_SHOWN))
}

/** Says that something did not work, wherever on the page someone is by then. */
export const showFailure = (text: string, action?: Toast['action']) => show({ text, action, isFailure: true })

/** Says that something was done which cannot be seen on the page. What can be seen needs no message. */
export const showNote = (text: string, action?: Toast['action']) => show({ text, action, isFailure: false })

export const dismissToast = (id: number) => toasts.set(toasts.get().filter((toast) => toast.id !== id))

export const useToasts = () => useStore(toasts, (all) => all)
