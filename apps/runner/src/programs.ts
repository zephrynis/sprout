/** What runs in each kind of container, with the images of this package's Dockerfile. */
import { claudeReader } from './claude/output.ts'
import { claudeHosts, claudePrograms } from './claude/programs.ts'
import { codexReader } from './codex/output.ts'
import { codexHosts, codexPrograms } from './codex/programs.ts'
import type { AgentConfig, DockerConfig, Program } from './docker/docker.ts'

const gitPrograms = (image: string): Omit<DockerConfig['programs'], 'tools'> => ({
  fetch: { image, command: ['node', '/app/fetch.ts'] },
  changes: { image, command: ['node', '/app/changes.ts'] },
  check: { image, command: ['node', '/app/check.ts'] },
  push: { image, command: ['node', '/app/push.ts'] },
})

export const toolsProgram = (image: string): Program => ({ image, command: ['node', '/app/server.ts'] })

export const programs = (images: { git: string; tools: string }): DockerConfig['programs'] => ({
  ...gitPrograms(images.git),
  tools: toolsProgram(images.tools),
})

export const claudeAgent = (image: string): AgentConfig => ({
  home: '/claude',
  programs: claudePrograms(image),
  reader: claudeReader,
  hosts: claudeHosts,
  seesFiles: true,
  // Its names for the latest of each kind.
  models: ['opus', 'sonnet', 'fable'],
})

export const codexAgent = (image: string): AgentConfig => ({
  home: '/codex',
  programs: codexPrograms(image),
  reader: codexReader,
  hosts: codexHosts,
  // Unlike those of Claude Code, its file tools could also read its own sign-in. See `codex/config.ts`.
  seesFiles: false,
  // What this version suggests itself.
  models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'],
})

/** Codex is only there if the operator has built its image and named it. */
export const agents = (images: { claude: string; codex?: string }): DockerConfig['agents'] => ({
  claude: claudeAgent(images.claude),
  ...(images.codex && { codex: codexAgent(images.codex) }),
})
