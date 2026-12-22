import { createLink } from '@tanstack/react-router'
import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button/button'
import { ButtonAnchor } from '@/components/ui/button-link'
import styles from './auth-button.module.css'

const classes = (className?: string) => [styles.button, className].filter(Boolean).join(' ')

/** The full-size button of the public pages. `primary` marks the one main action. */
export function AuthButton({ primary = false, className, ...props }: { primary?: boolean } & Omit<ComponentProps<typeof Button>, 'variant'>) {
  return <Button variant="secondary" {...props} data-main={primary || undefined} className={classes(className)} />
}

/** The same button as a plain link, e.g. to a single sign-on provider. */
export function AuthAnchor({ primary = false, className, ...props }: { primary?: boolean } & ComponentProps<'a'>) {
  return <ButtonAnchor {...props} data-main={primary || undefined} className={classes(className)} />
}

/** The same button as a link to a page of the app. */
export const AuthLink = createLink(AuthAnchor)
