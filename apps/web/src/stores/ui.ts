import { create } from 'zustand'
import type { IssueDraft } from '@/lib/api/client'

interface UIState {
  /** `null` when the create-issue dialog is closed; otherwise the values it opens with. */
  createIssue: Partial<IssueDraft> | null
  openCreateIssue: (defaults?: Partial<IssueDraft>) => void
  closeCreateIssue: () => void
}

/** Client-only UI state that more than one part of the app needs to reach. */
export const useUI = create<UIState>()((set) => ({
  createIssue: null,
  openCreateIssue: (defaults = {}) => set({ createIssue: defaults }),
  closeCreateIssue: () => set({ createIssue: null }),
}))
