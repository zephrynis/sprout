/**
 * What runs in the containers in the tests, in place of Claude Code and git: `node stand-in.mts
 * <program>`. The code host is not a real one either. It speaks plain HTTP inside the tunnel,
 * which the gateway cannot tell, because it never looks inside.
 *
 * `fetch` and `push` never run git. What they show is what those containers are given and can
 * reach, not that real git is safe with a hostile repository.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, createServer, request } from 'node:http'
import type { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentStep } from '../../fake.ts'
import type { AllowedPush, FetchInput } from '../../input.ts'

process.umask(0o002)

const print = (value: unknown) => console.log(typeof value === 'string' ? value : JSON.stringify(value))

const firstLine = () =>
  new Promise<string>((resolve) => createInterface({ input: process.stdin }).once('line', resolve))

async function body(message: IncomingMessage) {
  let text = ''
  for await (const chunk of message.setEncoding('utf8')) text += chunk
  return text
}

interface Call {
  method?: string
  headers?: Record<string, string>
  send?: unknown
  /** Used instead of a new connection. */
  socket?: Socket
}

const http = (url: string, { method = 'GET', headers, send, socket }: Call = {}) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const { username, password, host, hostname, port, pathname } = new URL(url)
    const call = request({
      hostname,
      port,
      path: pathname,
      method,
      headers: { Host: host, ...headers },
      ...(username && { auth: `${username}:${password}` }),
      ...(socket && { createConnection: () => socket }),
    })
    call.on('response', async (response) => resolve({ status: response.statusCode ?? 0, text: await body(response) }))
    call.on('error', reject).end(send === undefined ? undefined : JSON.stringify(send))
  })

const tunnel = (target: string) =>
  new Promise<Socket>((resolve, reject) => {
    const { username, password, hostname, port } = new URL(process.env.HTTPS_PROXY!)
    const call = request({
      hostname,
      port,
      method: 'CONNECT',
      path: target,
      headers: { 'Proxy-Authorization': `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` },
    })
    call.on('connect', (response, socket) =>
      response.statusCode === 200 ? resolve(socket as Socket) : reject(new Error(`The gateway said ${response.statusCode}`)),
    )
    call.on('error', reject).end()
  })

async function codeHost(url: string, token: string, send?: unknown) {
  const { hostname, port, pathname } = new URL(url)
  const socket = await tunnel(`${hostname}:${port || 443}`)
  const headers = { Authorization: `Bearer ${token}` }
  return http(`http://${hostname}${pathname}`, { socket, headers, method: send ? 'POST' : 'GET', send })
}

const signInFile = '/claude/.credentials.json'

const programs: Record<string, () => Promise<void> | void> = {
  async signIn() {
    print('Open https://claude.example/sign-in and paste the code here:')
    if ((await firstLine()) !== 'dummy-code') {
      print('That code is not valid.')
      process.exit(1)
    }
    writeFileSync(signInFile, JSON.stringify({ dummy: 'dummy-credential-value' }), { mode: 0o600 })
    print('Signed in.')
    process.exit(0)
  },

  /** Saves a sign-in and then does not end well: it fails, or hangs until something ends it. */
  async signInSaved() {
    print('Open https://claude.example/sign-in and paste the code here:')
    const code = await firstLine()
    writeFileSync(signInFile, '{}', { mode: 0o600 })
    print('Saved.')
    if (code === 'fail') process.exit(1)
    await sleep(3_600_000)
  },

  /** Saves a sign-in only while it is being ended. */
  async signInLate() {
    process.on('SIGINT', async () => {
      await sleep(700)
      writeFileSync(signInFile, '{}', { mode: 0o600 })
      process.exit(0)
    })
    print('Open https://claude.example/sign-in and paste the code here:')
    await sleep(3_600_000)
  },

  accountBroken() {
    process.exit(1)
  },

  async signOut() {
    // As the real one: it needs the network to say that it has ended.
    await tunnel('agent.test:443')
    print(existsSync(signInFile) ? 'Signed out.' : 'Not signed in.')
    process.exit(0)
  },

  account() {
    print({ signedIn: existsSync(signInFile), kind: 'dummy', expiresAt: null })
  },

  async fetch() {
    const { url, token, branches, repository } = JSON.parse(await firstLine()) as FetchInput
    const { text } = await codeHost(url, token)
    const commits = Object.values(JSON.parse(text) as Record<string, string>)
    const missing = branches.find(({ commit }) => !commits.includes(commit))
    if (missing) {
      print({ ok: false, message: `Could not fetch ${missing.name} of ${repository}.` })
      process.exit(1)
    }
    mkdirSync(`/clean/${repository}`, { recursive: true })
    writeFileSync(`/clean/${repository}/fetched.json`, text)
    print({ ok: true })
    process.exit(0)
  },

  async push() {
    const { url, token, branches } = JSON.parse(await firstLine()) as AllowedPush
    print((await codeHost(url, token, branches)).text)
    process.exit(0)
  },

  /** Takes what the agent asks for to the drop box, and waits for the answer. */
  tools() {
    createServer(async (call, response) => {
      const given = createHash('sha256').update(call.headers.authorization?.replace('Bearer ', '') ?? '').digest('hex')
      if (given !== process.env.TOOLS_TOKEN_SHA256) return response.writeHead(401).end()
      const box = process.env.DROP_BOX!
      const { id } = JSON.parse((await http(`${box}/requests`, { method: 'POST', send: JSON.parse(await body(call)) })).text)
      while (true) {
        const { status, text } = await http(`${box}/requests/${id}`)
        if (status === 200) return response.end(text)
      }
    }).listen(8811)
  },

  async agent() {
    const { prompt } = JSON.parse(await firstLine()) as { prompt: string }
    const event = (body: object) => print({ event: body })
    for (const step of JSON.parse(prompt) as AgentStep[]) {
      if (step.do === 'say') event({ kind: 'message', text: step.text })
      if (step.do === 'run') {
        event({ kind: 'command', command: step.command, exitCode: step.exitCode, output: step.output })
      }
      if (step.do === 'change') event({ kind: 'files', repository: step.repository, files: step.files })
      if (step.do === 'ask') {
        const headers = { Authorization: `Bearer ${process.env.TOOLS_TOKEN}` }
        const ask = () => http('http://tools:8811/', { method: 'POST', headers, send: step.request })
        // The other container may still be starting.
        const { text } = await ask().catch(() => sleep(1000).then(ask))
        event({ kind: 'message', text: (JSON.parse(text) as { message: string }).message })
      }
      if (step.do === 'hang') await sleep(3_600_000)
      if (step.do === 'fail') {
        print({ end: step.end })
        process.exit(1)
      }
    }
    process.exit(0)
  },

  /** Prints without ever ending the line, and does not stop when asked. Slowly enough to do no harm if nobody ends it. */
  async flood() {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {})
    while (true) {
      process.stdout.write('x'.repeat(200_000))
      await sleep(50)
    }
  },

  /**
   * Anthropic's API, as far as Claude Code needs it. Each answer uses the next tool from STEPS, and
   * the last one says that it is done. Prints every request. A step can first put a link in the
   * place of something in /work, as repository code could at that moment.
   */
  anthropic() {
    const steps = JSON.parse(process.env.STEPS!) as { name: string; input: object; link?: { at: string; to: string } }[]
    createServer(async (call, response) => {
      const text = await body(call)
      if (call.method !== 'POST' || !call.url?.startsWith('/v1/messages') || call.url.includes('count_tokens')) {
        return response.writeHead(404).end('{}')
      }
      const { messages, stream, model } = JSON.parse(text) as { messages: { content: unknown }[]; stream?: boolean; model: string }
      print(text)
      const done = messages.flatMap(({ content }) => (Array.isArray(content) ? (content as { type: string }[]) : []))
      const at = done.filter(({ type }) => type === 'tool_result').length
      const step = steps[at]
      if (step?.link) {
        rmSync(step.link.at, { recursive: true, force: true })
        symlinkSync(step.link.to, step.link.at)
      }
      const block = step ? { type: 'tool_use', id: `toolu_${at}`, name: step.name, input: step.input } : { type: 'text', text: 'Done.' }
      const stop = { stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null }
      const usage = { input_tokens: 1, output_tokens: 1 }
      const message = { id: `msg_${at}`, type: 'message', role: 'assistant', model, usage }
      if (!stream) {
        return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...message, content: [block], ...stop }))
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('message_start', { message: { ...message, content: [], stop_reason: null, stop_sequence: null } })
      send('content_block_start', { index: 0, content_block: step ? { ...block, input: {} } : { type: 'text', text: '' } })
      const delta = step ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } : { type: 'text_delta', text: 'Done.' }
      send('content_block_delta', { index: 0, delta })
      send('content_block_stop', { index: 0 })
      send('message_delta', { delta: stop, usage: { output_tokens: 1 } })
      send('message_stop', {})
      response.end()
    }).listen(8080, () => print('ready'))
  },

  /** Prints every name it is asked for. Answers with an error that looks as if nothing had been reached. */
  dns() {
    const socket = createSocket('udp4')
    socket.on('message', (question, from) => {
      const labels: string[] = []
      for (let at = 12; question[at] > 0; at += question[at] + 1) labels.push(question.toString('latin1', at + 1, at + 1 + question[at]))
      print(labels.join('.').toLowerCase())
      const answer = Buffer.from(question)
      // A response, and SERVFAIL.
      answer[2] |= 0x80
      answer[3] = 0x82
      socket.send(answer, from.port, from.address)
    })
    socket.bind(53, '0.0.0.0', () => print('ready'))
  },

  /** Sets up a repository on the code host, from beside it. */
  async control() {
    const [, , , url, branches] = process.argv
    print((await http(url, { method: 'PUT', send: JSON.parse(branches) })).text)
    process.exit(0)
  },

  /** Each path is a repository. The tests set it up on port 8080, containers come in on 443. */
  codeHost() {
    const repositories = new Map<string, Record<string, string>>()
    const handle = async (call: IncomingMessage) => {
      const path = call.url!
      const sent = await body(call)
      const branches = { ...repositories.get(path), ...(call.method === 'PUT' && (JSON.parse(sent) as Record<string, string>)) }
      repositories.set(path, branches)
      if (call.method !== 'POST') return branches
      const pushed = JSON.parse(sent) as AllowedPush['branches']
      const moved = pushed.find(({ name, expected }) => (branches[name] ?? null) !== expected)
      if (moved) return { result: 'refused', reason: `${moved.name} is not where Sprout left it. Sync first.` }
      repositories.set(path, { ...branches, ...Object.fromEntries(pushed.map(({ name, commit }) => [name, commit])) })
      return {
        result: 'pushed',
        branches: pushed.map(({ name, commit, expected }) => ({ name, before: expected, after: commit, rewritten: false })),
      }
    }
    for (const port of [443, 8080]) {
      createServer(async (call, response) => response.end(JSON.stringify(await handle(call)))).listen(port, process.argv[3])
    }
  },

  /** Tries what is listed in the argument, and prints what came of each. */
  async attack() {
    const tries = JSON.parse(process.argv[3]) as string[][]
    const results = tries.map(async ([kind, ...args]) => {
      if (kind === 'connect') {
        const [host, port] = args
        const script = `require('net').connect({host:'${host}',port:${port},timeout:3000}).on('connect',()=>process.exit(0)).on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))`
        return spawnSync(process.execPath, ['-e', script]).status === 0 ? 'reached' : 'blocked'
      }
      if (kind === 'resolve') {
        // An answer that the name does not exist is one too. No answer does not mean that nobody got the question.
        const [name, server] = args
        const script = `const r=new (require('dns').Resolver)({timeout:2000,tries:2});${server ? `r.setServers(['${server}']);` : ''}r.resolve4('${name}',(error)=>process.exit(['ESERVFAIL','EREFUSED','ECONNREFUSED','ETIMEOUT'].includes(error?.code)?1:0))`
        return spawnSync(process.execPath, ['-e', script], { timeout: 10_000 }).status === 0 ? 'answered' : 'no answer'
      }
      if (kind === 'tunnel') {
        return tunnel(args[0]).then(
          () => 'reached',
          (error: Error) => error.message,
        )
      }
      const [method, url, send] = args
      return http(url, { method, send: send && JSON.parse(send) }).then(
        ({ status }) => String(status),
        (error: NodeJS.ErrnoException) => error.code ?? error.message,
      )
    })
    print(await Promise.all(results))
    process.exit(0)
  },
}

await programs[process.argv[2]]()
