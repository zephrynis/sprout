import { useQuery } from '@tanstack/react-query'
import { ButtonLink } from '@/components/ui/button-link'
import type { AgentRun } from '@/lib/api/agents'
import { agentAccountsQuery } from '@/lib/api/queries'
import styles from './runs.module.css'

/**
 * Whether a run ended because of the sign-in, and nothing can be started until that is mended. Someone who is
 * signed in to another program can go on with that one.
 */
export function useNeedsSignIn(run: AgentRun) {
  const ended = run.needs === 'sign_in'
  const { data } = useQuery({ ...agentAccountsQuery, enabled: ended })
  return ended && ![data?.claude, data?.codex].some((account) => account?.status === 'connected')
}

export function ConnectAgent({ agent, isPrimary = false }: { agent: AgentRun['agent']; isPrimary?: boolean }) {
  return (
    <ButtonLink to="/account/agents" className={styles.button} {...(isPrimary ? { 'data-primary': '' } : {})}>
      Connect {agent.title}
    </ButtonLink>
  )
}
