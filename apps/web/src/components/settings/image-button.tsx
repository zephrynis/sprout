import { useRef, type ReactNode } from 'react'
import { squareImage } from '@/lib/image'
import { SettingsButton } from './settings-button'

/** Lets someone choose a picture, and crops it to a square of `size` pixels. */
export function ImageButton({
  label,
  size,
  disabled,
  className,
  children,
  onImage,
}: {
  /** Names the file field for screen readers. */
  label: string
  size: number
  disabled?: boolean
  className?: string
  children: ReactNode
  /** Given a `data:` URL, or null if the file could not be read as an image. */
  onImage: (image: string | null) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        aria-label={label}
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          // So choosing the same file again still counts as a change.
          event.target.value = ''
          if (file) void squareImage(file, size).catch(() => null).then(onImage)
        }}
      />
      <SettingsButton disabled={disabled} className={className} onClick={() => input.current?.click()}>
        {children}
      </SettingsButton>
    </>
  )
}
