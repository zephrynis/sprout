/** How the image `codex` of this package's Dockerfile is used. */
import type { AgentConfig } from '../docker/docker.ts'

/**
 * What Codex itself connects to: the first for work with a ChatGPT plan, the second to sign in and to
 * renew that, the third for work with a key of the API. The page to sign in is opened by the person's browser.
 */
export const codexHosts = ['chatgpt.com:443', 'auth.openai.com:443', 'api.openai.com:443']

export const codexPrograms = (image: string): AgentConfig['programs'] => ({
  signIn: {
    // Shows a code to enter at OpenAI. The other way needs a browser on the same machine. An earlier sign-in goes
    // first: if this attempt comes to nothing, one that OpenAI has rejected would look like its result.
    subscription: { image, command: ['sh', '-c', 'rm -f "$CODEX_HOME/auth.json" && exec codex login --device-auth'] },
    api_key: { image, command: ['node', '/app/api-key.ts'] },
  },
  account: { image, command: ['node', '/app/account.ts'] },
  signOut: { image, command: ['codex', 'logout'] },
  clear: { image, command: ['node', '/app/clear.ts'] },
  agent: { image, command: ['node', '/app/work.ts'] },
})
