import { IconSeedlingFilled } from '@tabler/icons-react'
import { useId, type ComponentProps, type CSSProperties, type ReactNode, type Ref } from 'react'
import { Input } from '@/components/ui/input'
import styles from '@/components/arc-public/arc-public.module.css'

/** The centred card that the sign-in, sign-up, invite and OAuth pages share. */
export function AuthLayout({
  title,
  description,
  children,
  footer,
  logoRef,
  logoTop,
}: {
  title: string
  description: string
  children: ReactNode
  /** Shown under the card, e.g. a link to the other auth page. */
  footer?: ReactNode
  logoRef?: Ref<HTMLDivElement>
  /**
   * Distance in px from the top of the page to the logo. Without it the card is centred, so a step of a different
   * height would move the logo and heading; pass the previous step's distance to keep them where they were.
   */
  logoTop?: number
}) {
  return (
    <main
      data-arc-v2=""
      data-theme="dark"
      className={styles.page}
      data-anchored={logoTop === undefined ? undefined : ''}
      style={logoTop === undefined ? undefined : ({ '--logo-top': `${logoTop}px` } as CSSProperties)}
    >
      <div className={styles.card}>
        <div className={styles.header}>
          <div ref={logoRef} className={styles.mark}>
            <IconSeedlingFilled aria-hidden="true" className="size-5" />
          </div>
          <div>
            <h1 className={styles.title}>{title}</h1>
            <p className={styles.description}>{description}</p>
          </div>
        </div>
        <div className={styles.body}>{children}</div>
        {footer && <p className={styles.footer}>{footer}</p>}
      </div>
    </main>
  )
}

/** A labelled input with an optional error message announced to screen readers. */
export function Field({
  label,
  error,
  hint,
  ...inputProps
}: ComponentProps<typeof Input> & { label: string; error?: string; hint?: string }) {
  const id = useId()
  const messageId = `${id}-message`
  const message = error ?? hint
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={message ? messageId : undefined}
        className="h-9"
        {...inputProps}
      />
      {message && (
        <p id={messageId} className={error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
          {message}
        </p>
      )}
    </div>
  )
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateEmail(email: string) {
  if (!email.trim()) return 'Enter your email address.'
  if (!EMAIL_PATTERN.test(email.trim())) return 'Enter a valid email address, like name@example.com.'
  return undefined
}
