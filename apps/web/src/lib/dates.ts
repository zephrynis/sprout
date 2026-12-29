const deadlineFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

/** Reads a `YYYY-MM-DD` date as local; `new Date('2026-12-20')` would be UTC midnight and can show the day before. */
export function fromISODate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/** A local calendar date as `YYYY-MM-DD`, the shape the API stores dates in. */
export function toISODate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export const todayISO = () => toISODate(new Date())

/** Moves by whole months and keeps the day, clamped to the shorter month: January 31 plus one month is February 28. */
export function shiftMonths(date: Date, amount: number) {
  const lastDay = new Date(date.getFullYear(), date.getMonth() + amount + 1, 0).getDate()
  return new Date(date.getFullYear(), date.getMonth() + amount, Math.min(date.getDate(), lastDay))
}

/** Formats a `YYYY-MM-DD` deadline for display, e.g. "Dec 20". */
export const formatDeadline = (deadline: string) => deadlineFormat.format(fromISODate(deadline))

const fullFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

/** A moment as its local date, e.g. "Dec 20, 2026". */
export const fullDate = (iso: string) => fullFormat.format(new Date(iso))

/** Formats a `YYYY-MM-DD` deadline with its year, e.g. "Dec 20, 2026". */
export const formatFullDeadline = (deadline: string) => fullFormat.format(fromISODate(deadline))

const MINUTE = 60_000

/** "just now", "5 minutes ago", "3 hours ago", then a date. */
export function ago(iso: string) {
  const elapsed = Date.now() - new Date(iso).getTime()
  const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'} ago`
  if (elapsed < 2 * MINUTE) return 'just now'
  if (elapsed < 60 * MINUTE) return plural(Math.floor(elapsed / MINUTE), 'minute')
  if (elapsed < 24 * 60 * MINUTE) return plural(Math.floor(elapsed / (60 * MINUTE)), 'hour')
  if (elapsed < 7 * 24 * 60 * MINUTE) return plural(Math.floor(elapsed / (24 * 60 * MINUTE)), 'day')
  return `on ${fullDate(iso)}`
}
