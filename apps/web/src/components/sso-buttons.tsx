import { Button } from '@/components/ui/button'
import type { AuthConfig } from '@/lib/api/client'

/**
 * A "Continue with …" button for each single sign-on provider. These are plain links: the
 * API sends the browser to the provider and brings it back signed in.
 */
export function SsoButtons({
  providers,
  redirect,
  invite,
  divider = false,
}: {
  providers: AuthConfig['providers']
  /** In-app address to land on afterwards. */
  redirect?: string
  /** Invite token, so a new account joins that workspace. */
  invite?: string
  /** Draws an "or" line underneath, for when a password form follows. */
  divider?: boolean
}) {
  if (providers.length === 0) return null
  const params = new URLSearchParams()
  if (redirect) params.set('redirect', redirect)
  if (invite) params.set('invite', invite)
  const query = params.size ? `?${params}` : ''

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        {providers.map((provider) => (
          <Button key={provider.slug} asChild variant="outline" size="lg">
            <a href={`/api/auth/oidc/${encodeURIComponent(provider.slug)}/start${query}`}>
              Continue with {provider.name}
            </a>
          </Button>
        ))}
      </div>
      {divider && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          or
          <span className="h-px flex-1 bg-border" />
        </div>
      )}
    </div>
  )
}
