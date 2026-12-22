import { useRef } from 'react'
import { fromISODate, toISODate } from '@/lib/dates'
import { DatePicker } from './date-picker/date-picker'
import styles from './date-property.module.css'
import { useCalendarFit } from './use-calendar-fit'

/** A date in the properties column. Dates are `YYYY-MM-DD`, or null when none is set. */
export function DateProperty({
  label,
  placeholder,
  value,
  overdue,
  keepOnScreen = false,
  onChange,
}: {
  label: string
  placeholder: string
  value: string | null
  overdue: boolean
  /** Flips or shifts the calendar when there is no room for it below the field. */
  keepOnScreen?: boolean
  onChange: (value: string | null) => void
}) {
  const field = useRef<HTMLDivElement>(null)
  useCalendarFit(field, keepOnScreen)
  return (
    <div ref={field} className={styles.field}>
      <DatePicker
        label={label}
        placeholder={placeholder}
        className={styles.date}
        data-overdue={overdue || undefined}
        value={value ? fromISODate(value) : undefined}
        onChange={(date) => {
          const next = date ? toISODate(date) : null
          if (next !== value) onChange(next)
        }}
        showToday
      />
    </div>
  )
}
