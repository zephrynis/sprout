/**
 * Runs commands for the agent, beside the code of the repository: an MCP server with one tool.
 * *open*, *publish* and *sync* come with later steps of docs/agents-design.md.
 *
 * **Nothing here is trusted by anyone else.** The commands run as the same user, so repository code
 * can read all this process knows, end it, or answer in its place. It therefore only gets the hash
 * of its token, and what it says is taken for what the repository's code says.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, createServer } from 'node:http'
import { dirname, resolve } from 'node:path'

const maxBodyBytes = 1_000_000
/** What the agent gets to read of a command's output: its end. */
const maxOutput = 30_000

// The agent is another user in the same group, and has to be able to change what is made here.
process.umask(0o002)

const { TOOLS_TOKEN_SHA256 = '', COMMAND_SECONDS, DROP_BOX: _dropBox, ...commandEnv } = process.env
const maxSeconds = Number(COMMAND_SECONDS) || 300

/** Each repository that was fetched gets a working copy at /work/<owner>/<name>. */
function prepareWorkingCopies() {
  // Both folders belong to other users, which git would otherwise refuse. The name is for commits.
  const config = '[safe]\n\tdirectory = *\n[user]\n\tname = Sprout agent\n\temail = agent@sprout.invalid\n[gc]\n\tauto = 0\n'
  writeFileSync(`${process.env.HOME}/.gitconfig`, config)
  return readdirSync('/clean')
    .filter((name) => name.endsWith('.git'))
    .map((name) => {
      const folder = `/work/${decodeURIComponent(name.slice(0, -'.git'.length))}`
      if (!existsSync(folder)) {
        mkdirSync(dirname(folder), { recursive: true })
        // The history stays where it is, because /clean never loses anything during a run.
        const { status } = spawnSync('git', ['clone', '--quiet', '--shared', `/clean/${name}`, folder], { stdio: 'inherit' })
        if (status !== 0) throw new Error('Could not make a working copy.')
      }
      return folder
    })
}

const folders = prepareWorkingCopies()
const home = folders.length === 1 ? folders[0] : '/work'
const shell = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'

function run(command: string, folder: string, seconds: number) {
  return new Promise<{ exitCode: number; output: string }>((done) => {
    // A group of its own, so that all it started can be ended with it.
    const child = spawn(shell, ['-c', command], { cwd: folder, env: commandEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let isCut = false
    let isLate = false
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        output += text
        if (output.length > maxOutput) {
          output = output.slice(-maxOutput)
          isCut = true
        }
      })
    }
    const timer = setTimeout(() => {
      isLate = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // It has just ended.
      }
    }, seconds * 1000)
    const finish = (code: number) => {
      clearTimeout(timer)
      child.stdout.destroy()
      child.stderr.destroy()
      const notes = [isCut && '[Only the end of the output is shown.]', isLate && `[Ended after ${seconds} seconds.]`].filter(Boolean)
      done({ exitCode: isLate ? 124 : code, output: [...notes, output].join('\n') })
    }
    child.on('error', () => finish(127))
    // Not when its output closes: something it left running in the background can hold that open.
    child.on('exit', (code) => setTimeout(() => finish(code ?? 137), 100))
  })
}

const tool = {
  name: 'run',
  description:
    'Runs a shell command where the code is, with git and the tools of the project. The files are the same ones that ' +
    'your file tools see. Returns the exit code and the end of the output. Nothing can be typed into it.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'For the shell.' },
      folder: { type: 'string', description: `Where to run it. ${home} if left out.` },
      seconds: { type: 'number', description: `When to give up on it. At most, and if left out, ${maxSeconds}.` },
    },
    required: ['command'],
  },
}

interface Message {
  id?: string | number
  method?: string
  params?: { protocolVersion?: string; name?: string; arguments?: { command?: unknown; folder?: unknown; seconds?: unknown } }
}

async function answer({ method, params }: Message): Promise<{ result: object } | { error: { code: number; message: string } }> {
  if (method === 'initialize') {
    const serverInfo = { name: 'sprout_tools', version: '1' }
    return { result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo } }
  }
  if (method === 'ping') return { result: {} }
  if (method === 'tools/list') return { result: { tools: [tool] } }
  if (method !== 'tools/call' || params?.name !== tool.name) return { error: { code: -32601, message: 'No such method or tool.' } }

  const { command, folder = home, seconds = maxSeconds } = params.arguments ?? {}
  if (typeof command !== 'string' || typeof folder !== 'string' || typeof seconds !== 'number') {
    return { error: { code: -32602, message: 'The command and the folder must be text, and seconds a number.' } }
  }
  const { exitCode, output } = await run(command, resolve(home, folder), Math.min(Math.max(seconds, 1), maxSeconds))
  // `src/claude/output.ts` reads the code from here.
  return { result: { content: [{ type: 'text', text: `Exit code: ${exitCode}\n${output}` }], isError: exitCode !== 0 } }
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBodyBytes) throw new Error('Too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as Message
}

const isAllowed = (header = '') => {
  const given = createHash('sha256').update(header.replace(/^Bearer /, '')).digest()
  const expected = Buffer.from(TOOLS_TOKEN_SHA256, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const server = createServer(async (request, response) => {
  if (!isAllowed(request.headers.authorization)) return response.writeHead(401).end()
  if (request.method !== 'POST') return response.writeHead(405).end()
  let message: Message
  try {
    message = await readBody(request)
  } catch {
    return response.writeHead(400, { Connection: 'close' }).end()
  }
  if (message.id === undefined) return response.writeHead(202).end()
  // As a stream, so that something arrives while a command takes long.
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  response.write(': started\n\n')
  const alive = setInterval(() => response.write(': still running\n\n'), 10_000)
  const reply = await answer(message)
  clearInterval(alive)
  response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply })}\n\n`)
})
server.requestTimeout = 0
server.listen(8811, () => console.log('ready'))
