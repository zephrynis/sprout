import { showFailure } from '@/lib/toasts'

/** Copies text, or says that it could not. The clipboard API is missing on plain http, where the older way still works. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const field = document.createElement('textarea')
    field.value = text
    field.style.position = 'fixed'
    field.style.opacity = '0'
    // Inside an open dialog, focus would be pulled back from anywhere else.
    ;(document.querySelector('[role="dialog"]') ?? document.body).append(field)
    field.select()
    const copied = document.execCommand('copy')
    field.remove()
    if (!copied) showFailure('Your browser did not allow copying. Select the text and copy it by hand.')
    return copied
  }
}
