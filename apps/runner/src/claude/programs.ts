/** How the image `claude` of this package's Dockerfile is used. */
import type { DockerConfig } from '../docker/docker.ts'

/**
 * What Claude Code itself connects to: the first for work and to look up the account, the second
 * to exchange the code and to sign out. The page on claude.ai is opened by the person's browser.
 */
export const claudeHosts = ['api.anthropic.com:443', 'platform.claude.com:443']

export const claudePrograms = (image: string): Pick<DockerConfig['programs'], 'signIn' | 'account' | 'signOut' | 'clear' | 'agent'> => ({
  signIn: {
    subscription: { image, command: ['claude', 'auth', 'login'] },
    console: { image, command: ['claude', 'auth', 'login', '--console'] },
  },
  account: { image, command: ['node', '/app/account.ts'] },
  signOut: { image, command: ['claude', 'auth', 'logout'] },
  clear: { image, command: ['node', '/app/clear.ts'] },
  agent: { image, command: ['node', '/app/work.ts'] },
})
