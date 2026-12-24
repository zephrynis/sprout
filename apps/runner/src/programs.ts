/** What runs in each kind of container, with the images of this package's Dockerfile. */
import { claudePrograms } from './claude/programs.ts'
import type { DockerConfig, Program } from './docker/docker.ts'

export const gitPrograms = (image: string): Pick<DockerConfig['programs'], 'fetch' | 'changes' | 'check' | 'push'> => ({
  fetch: { image, command: ['node', '/app/fetch.ts'] },
  changes: { image, command: ['node', '/app/changes.ts'] },
  check: { image, command: ['node', '/app/check.ts'] },
  push: { image, command: ['node', '/app/push.ts'] },
})

export const toolsProgram = (image: string): Program => ({ image, command: ['node', '/app/server.ts'] })

export const programs = (images: { claude: string; git: string; tools: string }): DockerConfig['programs'] => ({
  ...claudePrograms(images.claude),
  ...gitPrograms(images.git),
  tools: toolsProgram(images.tools),
})
