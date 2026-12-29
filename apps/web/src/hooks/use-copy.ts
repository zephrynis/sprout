import { useEffect, useState } from 'react'
import { copyText } from '@/lib/copy-text'

/** Copies text, and says for a moment that it was. */
export function useCopy() {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timeout)
  }, [copied])

  return { copied, copy: async (text: string) => setCopied(await copyText(text)) }
}
