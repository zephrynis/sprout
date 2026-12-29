/**
 * Starts Claude Code on one piece of work, in the container that holds the sign-in. It gets the
 * prompt on standard input and lets Claude Code print its own events, which `output.ts` reads.
 */
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

/** See docs/agents-design.md, section 3. The tests in claude.test.ts use the same ones. */
export const workFlags = [
  '--restricted',
  ...['--tools', 'Read,Edit,Write,Glob,Grep'],
  '--strict-mcp-config',
  ...['--permission-mode', 'dontAsk'],
  ...['--allowedTools', ['Read', 'Edit', 'Write', ...['run', 'open', 'publish', 'comment', 'read_comments', 'set_status'].map((name) => `mcp__sprout_tools__${name}`)].join()],
  '--no-session-persistence',
  ...['--output-format', 'stream-json'],
  '--verbose',
]

/**
 * For work that only reads, such as a review. Claude Code does not even hear of the command server, so
 * code that someone wants to have run, or wants to have say something, never gets to.
 */
export const readFlags = [
  '--restricted',
  ...['--tools', 'Read,Glob,Grep'],
  '--strict-mcp-config',
  ...['--permission-mode', 'dontAsk'],
  ...['--allowedTools', 'Read'],
  '--no-session-persistence',
  ...['--output-format', 'stream-json'],
  '--verbose',
]

const toolsUrl = 'http://tools:8811/'

async function work() {
  // The commands run as another user in the same group, who has to be able to change what is made here.
  process.umask(0o002)
  const line = await new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
  const { prompt, turns, model, readOnly = false } = JSON.parse(line) as { prompt: string; turns: number; model?: string; readOnly?: boolean }

  const { TOOLS_TOKEN, COMMAND_SECONDS, ...env } = process.env
  const headers = { Authorization: `Bearer ${TOOLS_TOKEN}` }
  const mcp = `${env.HOME}/mcp.json`
  if (!readOnly) writeFileSync(mcp, JSON.stringify({ mcpServers: { sprout_tools: { type: 'http', url: toolsUrl, headers } } }), { mode: 0o600 })

  // It first makes the working copy. If that never ends, the limit on silence ends all this.
  while (!(await fetch(toolsUrl, { headers, redirect: 'error' }).then(({ status }) => status === 405, () => false))) await sleep(300)

  const flags = [...(readOnly ? readFlags : [...workFlags, '--mcp-config', mcp]), ...(model ? ['--model', model] : [])]
  const child = spawn('claude', ['-p', ...flags, '--max-turns', String(turns)], {
    env: {
      ...env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      // The command server ends a command by itself. This is for one that repository code has taken over: while
      // Claude Code waits it keeps printing, so the limit on silence would not notice.
      MCP_TOOL_TIMEOUT: String((Number(COMMAND_SECONDS) + 30) * 1000),
    },
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  // It can end before it has read everything.
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  let isStopping = false
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      isStopping = true
      // False if it has ended, and this only waits for the rest to be published.
      if (!child.kill(signal)) process.exit(1)
    })
  }
  child.on('error', () => process.exit(1))
  child.on('exit', async (code) => {
    if (!isStopping && !readOnly) await finish(headers, (Number(COMMAND_SECONDS) + 30) * 1000)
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
