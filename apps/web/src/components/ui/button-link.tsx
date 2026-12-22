import { createLink } from '@tanstack/react-router'
import type { ComponentProps } from 'react'
import buttonStyles from './button/button.module.css'
import styles from './button-link.module.css'

/** An ordinary link drawn as a small secondary button, for addresses outside the app's routes. */
export function ButtonAnchor({ className, ...props }: ComponentProps<'a'>) {
  const classes = [buttonStyles.button, buttonStyles.secondary, buttonStyles.sm, styles.link, className]
  return <a {...props} className={classes.filter(Boolean).join(' ')} />
}

/** The same for a page of the app: takes the router's `to`, `params` and `search`. */
export const ButtonLink = createLink(ButtonAnchor)
