/** For a dialog's `onOpenAutoFocus`: starts in its first text field, or on its main button, instead of on Close. */
export function focusFirstField(event: Event) {
  const dialog = event.currentTarget as HTMLElement | null
  const target =
    dialog?.querySelector<HTMLElement>('input:not([type=hidden], :disabled)') ??
    dialog?.querySelector<HTMLElement>('button[type=submit]:not(:disabled)')
  if (!target) return
  event.preventDefault()
  target.focus()
}
