import { motionTokensV2 as tokens } from '@/components/arc-v2/motion-tokens'

export const rowMotion = {
  layout: 'position',
  initial: { y: 4 },
  animate: { y: 0, opacity: 1 },
  exit: { opacity: 0, transition: { duration: tokens.duration.exit } },
  transition: { duration: tokens.duration.standard, ease: tokens.ease.standard },
} as const
