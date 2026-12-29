/**
 * Starts Codex on one piece of work, in the container that holds the sign-in. It gets the prompt on
 * standard input and lets Codex print its own events, which `output.ts` reads. `../claude/work.ts` does the
 * same for Claude Code. Each image has only its own folder, so the two share no code.
 */
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { codexArguments, codexEnv, configFor, toolsUrl } from './config.ts'

/** Added to what Codex prints, as its last line. Codex itself has no limit on turns, and hides that a sign-in has ended. */
export type OwnEnd = 'turns' | 'signed_out'

/** What Codex says only among its errors when it cannot renew the sign-in. */
const signedOut = /could not be refreshed|log ?out and sign in again|refresh token (was|has|is)/i

/** Counts how often the model was asked: each time it uses `exec`, or a tool directly if it is a model without that. */
export function turnCounter() {
  const seen = { tool_call: 0, mcp_tool_call: 0 }
  return (line: string) => {
    try {
      const { type, item } = JSON.parse(line) as { type?: string; item?: { type?: string } }
      if (type === 'item.completed' && (item?.type === 'tool_call' || item?.type === 'mcp_tool_call')) seen[item.type]++
    } catch {
      // Not one of its events.
    }
    return seen.tool_call || seen.mcp_tool_call
  }
}

/**
 * Reads what Codex prints, line by line. `readline` also ends a line at U+2028 and U+2029, which JSON leaves as
 * they are, so an event that quotes one would arrive in pieces that nobody can read.
 */
export function eachLine(stream: Readable, use: (line: string) => void) {
  let begun = ''
  stream.setEncoding('utf8').on('data', (text: string) => {
    const [end, ...more] = text.split('\n')
    begun += end
    for (const next of more) {
      use(begun)
      begun = next
    }
  })
  stream.on('end', () => {
    if (begun) use(begun)
  })
}

async function work() {
  // The runner escapes in it what `readline` would take for the end of a line.
  const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
  const { prompt, turns, model, readOnly = false } = JSON.parse(line) as { prompt: string; turns: number; model?: string; readOnly?: boolean }

  const { COMMAND_SECONDS, ...env } = process.env
  // The command server ends a command by itself. This is for one that repository code has taken over.
  const toolSeconds = Number(COMMAND_SECONDS) + 30
  writeFileSync(`${env.CODEX_HOME}/config.toml`, configFor({ readOnly, toolSeconds }), { mode: 0o600 })

  // It first makes the working copy. If that never ends, the limit on silence ends all this.
  const headers = { Authorization: `Bearer ${env.TOOLS_TOKEN}` }
  while (!(await fetch(toolsUrl, { headers, redirect: 'error' }).then(({ status }) => status === 405, () => false))) await sleep(300)

  const child = spawn('codex', codexArguments(model), { cwd: env.HOME, env: { ...env, ...codexEnv }, stdio: ['pipe', 'pipe', 'pipe'] })
  // It can end before it has read everything.
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)

  let ownEnd: OwnEnd | null = null
  const count = turnCounter()
  eachLine(child.stdout, (printed) => {
    console.log(printed)
    if (ownEnd === 'turns' || count(printed) < turns) return
    ownEnd = 'turns'
    child.kill('SIGINT')
    setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
  })
  eachLine(child.stderr, (printed) => {
    console.error(printed)
    if (signedOut.test(printed)) ownEnd ??= 'signed_out'
  })

  let isStopping = false
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      isStopping = true
      // False if it has ended, and this only waits for the rest to be published.
      if (!child.kill(signal)) process.exit(1)
    })
  }
  child.on('error', () => process.exit(1))
  // Once all it printed has been read.
  child.on('close', async (code) => {
    // It can also have said so and then gone on, after signing in anew.
    if (ownEnd === 'turns' || (ownEnd && code !== 0)) console.log(JSON.stringify({ type: 'sprout.end', reason: ownEnd }))
    if (!isStopping && !readOnly) await finish(headers, toolSeconds * 1000)
    process.exit(code ?? 1)
  })
}

/** Has the command server publish what was committed and not published. That may not work, and the work is done all the same. */
async function finish(headers: Record<string, string>, limitMs: number) {
  // An empty line is no event, but shows the runner that this has not gone silent.
  const alive = setInterval(() => console.log(), 20_000)
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sprout/finish' })
    const response = await fetch(toolsUrl, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(limitMs) })
    // What it says comes from beside repository code, and nothing here depends on it.
    for await (const _chunk of response.body!) continue
  } catch {
    // Nothing more can be done about it.
  }
  clearInterval(alive)
}

if (import.meta.main) await work()
