import { ApiError } from '@/lib/api/client'
import { SettingsButton } from './settings-button'

/** The row under a form: its button, then what happened when it was last pressed. */
export function FormFooter({
  label,
  pendingLabel,
  pending,
  disabled,
  error,
  success,
}: {
  label: string
  pendingLabel: string
  pending: boolean
  disabled?: boolean
  error?: string
  success?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <SettingsButton data-primary type="submit" disabled={pending || disabled}>
        {pending ? pendingLabel : label}
      </SettingsButton>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        success && (
          <p role="status" className="text-sm text-muted-foreground">
            {success}
          </p>
        )
      )}
    </div>
  )
}

export const wrongPassword = (error: unknown) => error instanceof ApiError && error.code === 'wrong_password'
