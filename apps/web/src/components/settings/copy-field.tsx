import { IconCheck, IconCopy } from '@tabler/icons-react'
import { useCopy } from '@/hooks/use-copy'
import { SettingsButton } from './settings-button'

/** A read-only value with a button that copies it. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const { copied, copy } = useCopy()

  return (
    <div className="flex items-center gap-2">
      <input
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.currentTarget.select()}
        className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs outline-none focus:border-ring"
      />
      <SettingsButton onClick={() => void copy(value)}>
        {copied ? <IconCheck /> : <IconCopy />}
        {copied ? 'Copied' : 'Copy'}
      </SettingsButton>
    </div>
  )
}
