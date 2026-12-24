import { useQuery } from '@tanstack/react-query'
import { ButtonLink } from '@/components/ui/button-link'
import type { AgentRun } from '@/lib/api/agents'
import { agentAccountsQuery } from '@/lib/api/queries'
import styles from './runs.module.css'

/** Whether a run ended because of the sign-in, and that is still so. */
export function useNeedsSignIn(run: AgentRun) {
  const ended = run.needs === 'sign_in'
  const accounts = useQuery({ ...agentAccountsQuery, enabled: ended })
  return ended && accounts.data?.claude?.status !== 'connected'
}

export function ConnectClaude({ isPrimary = false }: { isPrimary?: boolean }) {
  return (
    <ButtonLink to="/account/agents" className={styles.button} {...(isPrimary ? { 'data-primary': '' } : {})}>
      Connect Claude Code
    </ButtonLink>
  )
}
