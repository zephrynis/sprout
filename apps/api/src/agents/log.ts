/** Turns what the runner reports into entries of a run's log. All of it is hostile text. */
import type { RunnerEvent } from './runner.ts'

/**
 * What tokens and keys look like. A safety net and no guarantee: a secret can look like anything, or
 * be printed in pieces.
 */
const secrets = [
  /\bgh[a-z]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{20,}/g,
  /\bsk-ant-[\w-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{32,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bxox[a-z]-[\w-]{20,}/g,
  /\bsprout_\w{20,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  // Only from the first `eyJ` of a word: trying each one again takes minutes on a long `-eyJ-eyJ-eyJ…`.
  /\beyJ(?<!\beyJ[\w-]*?eyJ)[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // A password in an address.
  /(?<=\b[a-z][a-z+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/g,
]

/** Takes out what looks like a token or a key. */
export const clean = (text: string) =>
  // Postgres does not store this character.
  secrets.reduce((left, pattern) => left.replace(pattern, '[hidden]'), text).replaceAll('\0', '\uFFFD')

export function textOf(event: RunnerEvent): string {
  switch (event.kind) {
    case 'message':
      return clean(event.text)
    case 'command':
      return JSON.stringify({ command: clean(event.command), exitCode: event.exitCode, output: clean(event.output) })
    case 'files':
      return JSON.stringify({ repository: clean(event.repository), files: event.files.map(clean), total: event.total })
  }
}
