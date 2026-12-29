import { z } from 'zod'

/** Only hex: the web app writes colours into stylesheets as they are. */
const color = z.string().regex(/^#[\da-f]{3,8}$/i, 'Use a hex colour.')

/** A colour theme in the format of Visual Studio Code. */
export const themeBody = z.object({
  id: z.string().min(1).max(500),
  name: z.string().min(1).max(200),
  type: z.enum(['dark', 'light']),
  /** Missing for Sprout's own, whose colours the web app has. */
  colors: z.record(z.string(), color).optional(),
  tokenColors: z
    .array(
      z.object({
        scope: z.union([z.string(), z.array(z.string())]).optional(),
        settings: z.object({ foreground: color, background: color, fontStyle: z.string().max(100) }).partial(),
      }),
    )
    .optional(),
})

export type Theme = z.infer<typeof themeBody>
