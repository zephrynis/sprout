/** Sorts changed files by what they are for, going by their path alone. */
import { createHash } from 'node:crypto'
import type { ChangedFile } from '../connections/code-host.ts'

export type Category = 'implementation' | 'tests' | 'documentation' | 'configuration' | 'generated'

const GENERATED = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|flake\.lock|packages\.lock\.json)$/,
  /(^|\/)(dist|vendor|node_modules|__generated__|generated)\//,
  /\.(min\.(js|css)|map|snap|pb\.go|g\.dart|designer\.cs)$/i,
  /(\.|_)(gen|generated)\.[^./]+$/i,
  // Drizzle's and Prisma's descriptions of a database, written next to each migration.
  /(^|\/)drizzle\/(meta\/|\d{14}_[^/]+\/snapshot\.json$)/,
]
const TESTS = [/(^|\/)(tests?|specs?|__tests__|__mocks__|e2e|fixtures?|testdata|cypress)\//i, /[._-](test|tests|spec|e2e)\.[^./]+$/i, /(^|\/)test_[^/]+\.py$/, /(Test|Tests|Spec)\.(java|kt|cs|swift|scala|php)$/]
const DOCUMENTATION = [/\.(md|mdx|rst|adoc|txt)$/i, /(^|\/)docs?\//i, /(^|\/)(LICEN[CS]E|NOTICE|AUTHORS|CHANGELOG|README)[^/]*$/i]
const CONFIGURATION = [
  /\.(ya?ml|toml|ini|cfg|conf|properties|env|editorconfig|lock)$/i,
  /(^|\/)\.[^/]+$/,
  /(^|\/)\.(github|gitlab|forgejo|gitea|vscode|circleci|husky|devcontainer)\//,
  /(^|\/)(package|tsconfig[^/]*|jsconfig|deno|composer|components|turbo|nx|lerna|renovate)\.jsonc?$/,
  /(^|\/)(Dockerfile|Makefile|Caddyfile|Procfile|Jenkinsfile|Gemfile|go\.mod|CODEOWNERS)[^/]*$/,
  /\.config\.[^./]+$/,
]

/** The first that matches wins: a snapshot in a test folder is generated, a test's README is a test. */
export function categoryOf(path: string): Category {
  const matches = (patterns: RegExp[]) => patterns.some((pattern) => pattern.test(path))
  if (matches(GENERATED)) return 'generated'
  if (matches(TESTS)) return 'tests'
  if (matches(DOCUMENTATION)) return 'documentation'
  if (matches(CONFIGURATION)) return 'configuration'
  return 'implementation'
}

/** Lines changed in all files, and in those that do the work. */
export function countLines(files: ChangedFile[]) {
  const sum = (list: ChangedFile[], key: 'additions' | 'deletions') => list.reduce((total, file) => total + file[key], 0)
  const core = files.filter(({ path }) => categoryOf(path) === 'implementation')
  return {
    additions: sum(files, 'additions'),
    deletions: sum(files, 'deletions'),
    coreAdditions: sum(core, 'additions'),
    coreDeletions: sum(core, 'deletions'),
  }
}

/** Changes whenever what a file's diff shows changes, so a "reviewed" mark knows when it is out of date. */
export const patchHash = ({ path, previousPath, status, patch, additions, deletions }: ChangedFile) =>
  createHash('sha256').update(JSON.stringify([path, previousPath, status, patch, additions, deletions])).digest('hex').slice(0, 32)
