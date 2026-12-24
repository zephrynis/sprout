/** What runs in each kind of container, with the images of this package's Dockerfile. */
import { claudePrograms } from './claude/programs.ts'
import type { DockerConfig, Program } from './docker/docker.ts'

export const gitPrograms = (image: string): Pick<DockerConfig['programs'], 'fetch' | 'changes'> => ({
  fetch: { image, command: ['node', '/app/fetch.ts'] },
  changes: { image, command: ['node', '/app/changes.ts'] },
})

export const toolsProgram = (image: string): Program => ({ image, command: ['node', '/app/server.ts'] })

/** Ends at once with an error. Nothing can start it, because the server does not offer that call. */
const notBuiltYet = (image: string): Program => ({ image, command: ['false'] })

export const programs = (images: { claude: string; git: string; tools: string }): DockerConfig['programs'] => ({
  ...claudePrograms(images.claude),
  ...gitPrograms(images.git),
  tools: toolsProgram(images.tools),
  // Step 7 of docs/agents-design.md.
  push: notBuiltYet(images.git),
})
