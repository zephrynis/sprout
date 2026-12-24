/**
 * Says whether someone is signed in to Claude Code, by asking `claude auth status`. The program
 * also names their email address and organisation. Those stop here: Sprout has no use for them.
 */
import { spawnSync } from 'node:child_process'

interface AuthStatus {
  loggedIn?: boolean
  authMethod?: string
  subscriptionType?: string | null
  apiKeySource?: string
  loginExpiresAt?: string | null
}

const { stdout } = spawnSync('claude', ['auth', 'status', '--json'], { encoding: 'utf8', timeout: 50_000, maxBuffer: 100_000 })

let status: AuthStatus = {}
try {
  status = JSON.parse(stdout) as AuthStatus
} catch {
  // Refused below.
}
// Not the same as nobody being signed in: a sign-in may be there.
if (typeof status?.loggedIn !== 'boolean') {
  console.error('Claude Code did not say whether anyone is signed in.')
  process.exit(1)
}

function kindOf({ authMethod, subscriptionType, apiKeySource }: AuthStatus) {
  if (authMethod === 'claude.ai') {
    return subscriptionType ? `Claude ${subscriptionType[0].toUpperCase()}${subscriptionType.slice(1)}` : 'Claude plan'
  }
  return apiKeySource ? 'API billing' : (authMethod ?? '')
}

const ends = Date.parse(status.loginExpiresAt ?? '')
console.log(
  JSON.stringify({
    signedIn: status.loggedIn,
    kind: kindOf(status).slice(0, 100),
    expiresAt: Number.isNaN(ends) ? null : new Date(ends).toISOString(),
  }),
)
