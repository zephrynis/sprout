/**
 * What tokens and keys look like. A safety net and no guarantee: a secret can look like anything, or
 * be printed in pieces.
 *
 * The API hides the same ones again before it saves anything, in `agents/log.ts`. It trusts no runner, and
 * the two are installed separately, so each has the list. A test in the API compares them.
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
