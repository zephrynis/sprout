/** The agent of the tests with stand-in programs, for each backend. */
import type { AgentConfig, DockerConfig, Program } from '../docker/docker.ts'

/** In the place of Claude Code. What it prints are the events themselves. */
export const standInAgent = (standIn: (name: string) => Program): AgentConfig => ({
  home: '/claude',
  programs: {
    signIn: { subscription: standIn('signIn'), console: standIn('signIn') },
    account: standIn('account'),
    signOut: standIn('signOut'),
    clear: standIn('clear'),
    agent: standIn('agent'),
  },
  reader: () => (line) => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  },
  hosts: ['agent.test:443'],
  seesFiles: true,
  models: [],
})

/** The same with other programs in the place of some. */
export const withAgentPrograms = ({ agents }: Pick<DockerConfig, 'agents'>, changes: Partial<AgentConfig['programs']>): Pick<DockerConfig, 'agents'> => ({
  agents: { ...agents, claude: { ...agents.claude, programs: { ...agents.claude.programs, ...changes } } },
})
