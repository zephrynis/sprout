import type { RefObject } from 'react'
import { useShortcut } from '@/lib/shortcuts'

/** "/" jumps to the page's search field. */
export const useSearchShortcut = (field: RefObject<HTMLInputElement | null>) =>
  useShortcut('search', () => field.current?.focus())
