const deadlineFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

/** Formats a `YYYY-MM-DD` deadline for display, e.g. "Dec 20". */
export function formatDeadline(deadline: string) {
  // Parse as a local date; `new Date('2026-12-20')` would be UTC midnight and can show the day before.
  const [year, month, day] = deadline.split('-').map(Number)
  return deadlineFormat.format(new Date(year, month - 1, day))
}
