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

/** Formats a `YYYY-MM-DD` deadline for display, e.g. "Dec 20". */
export const formatDeadline = (deadline: string) => deadlineFormat.format(fromISODate(deadline))
