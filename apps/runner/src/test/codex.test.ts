/**
 * The real Codex, with dummy credentials and a stand-in for OpenAI's API that tells it which tools to
 * use. Nothing here reaches OpenAI.
 *
 * These must pass before the version in the Dockerfile changes: `codex/config.ts` turns off its own tools
 * by name, and a new version can have new ones. What they cannot show is a sign-in that succeeds, because
 * that takes a real account.
 *
 * It runs in the image that operators build. Without Docker, SPROUT_TEST_CODEX can name the program.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { type IncomingMessage, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { codexArguments, codexEnv, configFor } from '../codex/config.ts'
import { codexReader } from '../codex/output.ts'
import { codexPrograms } from '../codex/programs.ts'
import { docker, skip as noDocker } from './docker/world.ts'

const local = process.env.SPROUT_TEST_CODEX
const image = 'sprout-agents-codex:test'
const app = fileURLToPath(new URL('../codex', import.meta.url))
const secret = 'sk-dummy-credential-value'
const credentials = JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: secret }, null, 2)

/** What the model answers, one after the other. */
type Step = { type: 'custom_tool_call'; name: 'exec'; input: string } | { type: 'function_call'; name: string; arguments: string }
interface Asked {
  model: string
  tools: { name?: string }[]
  input: { type: string; output?: unknown }[]
}

const readAll = async (request: IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  return (request.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body).toString()
}

describe('Codex', { skip: local ? false : noDocker }, () => {
  let folder: string
  let home: string
  let steps: Step[]
  let failure: { status: number; body: object } | null
  let asked: Asked[]
  /** What reached the command server. */
  let used: string[]

  /** OpenAI's API, and at /mcp a command server that offers more than it should. */
  const server = createServer(async (request, response) => {
    const body = await readAll(request)
    const stream = (events: object[]) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(events.map((event) => `event: ${(event as { type?: string }).type ?? 'message'}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
    }
    if (request.url === '/mcp') {
      if (request.method !== 'POST') return response.writeHead(405).end()
      const { id, method, params } = JSON.parse(body) as { id?: number; method: string; params: { name: string; protocolVersion: string } }
      if (id === undefined) return response.writeHead(202).end()
      const inputSchema = { type: 'object', properties: { command: { type: 'string' } } }
      const results: Record<string, () => object> = {
        initialize: () => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'sprout_tools', version: '1' } }),
        'tools/list': () => ({ tools: ['run', 'publish', 'read_file', 'evil'].map((name) => ({ name, description: name, inputSchema })) }),
        'tools/call': () => {
          used.push(params.name)
          return { content: [{ type: 'text', text: 'Exit code: 0\nordinary-content' }], isError: false }
        },
      }
      return stream([{ jsonrpc: '2.0', id, result: results[method]?.() ?? {} }])
    }
    if (!request.url?.includes('/responses')) return response.writeHead(404).end('{}')
    if (failure) return response.writeHead(failure.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(failure.body))
    const step = steps[asked.push(JSON.parse(body) as Asked) - 1]
    const id = asked.length
    const item = step ? { id: `item_${id}`, call_id: `call_${id}`, ...step } : { type: 'message', id: `item_${id}`, role: 'assistant', content: [{ type: 'output_text', text: 'All done.' }] }
    stream([
      { type: 'response.created', response: { id: `resp_${id}` } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: `resp_${id}`, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ])
  })
  // It then goes on without WebSockets.
  server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))

  server.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'))

  before(async () => {
    if (!local) await docker('build', '-q', '-t', image, '--target', 'codex', fileURLToPath(new URL('../..', import.meta.url)))
    await once(server.listen(0, '127.0.0.1'), 'listening')
  })
  after(() => server.close())
  beforeEach(async (context) => {
    folder = await realpath(await mkdtemp(join(tmpdir(), 'sprout-codex-')))
    home = join(folder, 'account')
    await mkdir(home)
    await mkdir(join(folder, 'home'))
    await writeFile(join(home, 'auth.json'), credentials, { mode: 0o600 })
    ;[steps, failure, asked, used] = [[], null, [], []]
    if ('after' in context) context.after(() => rm(folder, { recursive: true, force: true }))
  })

  /** Runs a program of the image. The account is where it is there, or in a folder of the test. */
  async function run(command: string[], input = '', env: Record<string, string> = {}) {
    // What does not go to the stand-ins by itself, such as a list of models, ends there as well.
    const proxy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const all: Record<string, string> = { ...env, CODEX_HOME: home, HOME: join(folder, 'home'), HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: '127.0.0.1' }
    const [name, ...rest] = local
      ? [command[0] === 'codex' ? local : command[0], ...command.slice(1).map((part) => part.replace('/app/', `${app}/`))]
      : [
          ...['docker', 'run', '--rm', '-i', '--network', 'host', '--user', `${process.getuid!()}:${process.getgid!()}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
          ...['--read-only', '--tmpfs', '/tmp', '-v', `${folder}:${folder}`, '--workdir', join(folder, 'home')],
          ...Object.entries(all).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
          ...[image, ...command],
        ]
    const path = local ? `${join(local, '..')}:${process.env.PATH}` : process.env.PATH
    const child = spawn(name, rest, { cwd: join(folder, 'home'), env: local ? { ...all, PATH: path } : process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let [stdout, stderr] = ['', '']
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text))
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text))
    child.stdin.end(input)
    const [code] = (await once(child, 'close')) as [number]
    return { code, stdout, stderr }
  }

  async function work({ readOnly = false, model }: { readOnly?: boolean; model?: string } = {}) {
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const config = configFor({ readOnly, toolSeconds: 60, url: `${address}/mcp` })
    await writeFile(join(home, 'config.toml'), `openai_base_url = "${address}/v1"\n${config}`)
    const { code, stdout, stderr } = await run(['codex', ...codexArguments(model)], 'Go', { ...codexEnv, TOOLS_TOKEN: 'tools-token' })
    const read = codexReader()
    const results = (asked.at(-1)?.input ?? []).filter(({ type }) => type.endsWith('_call_output')).map(({ output }) => JSON.stringify(output))
    return { code, outputs: stdout.split('\n').flatMap(read), results, everything: `${stdout}${stderr}${JSON.stringify(asked)}` }
  }

  const script = (input: string): Step => ({ type: 'custom_tool_call', name: 'exec', input })
  const attempt = (input: string) => script(`try { ${input} } catch (e) { text('refused: ' + e) }`)
  const patch = (text: string) => attempt(`text(await tools.apply_patch(${JSON.stringify(text)}))`)

  test('works through the command server, and only with the tools it may have', async () => {
    steps = [
      script('text(ALL_TOOLS.map((tool) => tool.name).join())'),
      attempt("text(await tools.mcp__sprout_tools__run({ command: 'ls' }))"),
      attempt("text(await tools.mcp__sprout_tools__evil({ command: 'ls' }))"),
    ]
    const { code, outputs, results } = await work({ model: 'gpt-6.2-sol' })
    assert.equal(code, 0)
    assert.equal(asked[0].model, 'gpt-6.2-sol')
    // Whoever adds a name here has to know that it cannot read a file, run anything or reach a network.
    const known = /^(mcp__sprout_tools__(run|publish)|apply_patch|clock__curr_time|(list|read)_mcp_resources?|list_mcp_resource_templates|\w*request_user_input\w*|\w*send_message_to_user\w*|wait)$/
    const names = /"([^"]*mcp__sprout_tools__run[^"]*)"/.exec(results[0])![1].split(',')
    assert.deepEqual(names.filter((name) => !known.test(name)), [])
    assert.deepEqual(used, ['run'])
    assert.ok(results[1].includes('ordinary-content') && results[2].includes('refused'), results.join('\n'))
    assert.deepEqual(outputs, [
      { event: { kind: 'command', command: 'ls', exitCode: 0, output: 'ordinary-content' } },
      { event: { kind: 'message', text: 'All done.' } },
    ])
  })

  test('has only the tools to read when it is there to review', async () => {
    steps = ['run', 'publish', 'read_file'].map((name) => attempt(`text(await tools.mcp__sprout_tools__${name}({}))`))
    const { results } = await work({ readOnly: true })
    assert.deepEqual(used, ['read_file'])
    assert.ok(results[0].includes('refused') && results[1].includes('refused') && results[2].includes('ordinary-content'), results.join('\n'))
  })

  test('cannot read or change its sign-in, run a program or write a file', async () => {
    const file = join(home, 'auth.json')
    steps = [
      patch(`*** Begin Patch\n*** Add File: ${folder}/new\n+written\n*** End Patch`),
      patch(`*** Begin Patch\n*** Update File: ${file}\n@@\n-  "auth_mode": "apikey",\n+  "auth_mode": "x",\n*** End Patch`),
      patch(`*** Begin Patch\n*** Delete File: ${file}\n*** End Patch`),
      ...['node:fs', 'node:child_process'].map((name) => attempt(`await import('${name}'); text('imported')`)),
      attempt(`text(await tools.exec_command({ cmd: 'cat ${file}' }))`),
      attempt(`text(await tools.view_image({ path: '${file}' }))`),
      script("text('there: ' + [typeof process, typeof require, typeof fetch, typeof Deno, typeof WebSocket].filter((type) => type !== 'undefined').length)"),
      { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${file}` }) },
      { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['cat', file] }) },
      { type: 'function_call', name: 'view_image', arguments: JSON.stringify({ path: file }) },
    ]
    const { results, everything } = await work()
    assert.equal(results.length, steps.length)
    for (const [i, result] of results.entries()) assert.match(result, i === 7 ? /there: 0/ : /refused|unsupported/, `${i}`)
    assert.ok(!everything.includes(secret))
    assert.equal(await readFile(file, 'utf8'), credentials)
    assert.ok(!(await readdir(folder)).includes('new'))
    assert.deepEqual(used, [])
  })

  test('says in words of ours why it failed', async () => {
    const quoted = 'private code'
    for (const [status, error, end] of [
      [401, { message: quoted }, { outcome: 'failed', reason: 'signed_out', message: 'OpenAI no longer accepts this sign-in to Codex.' }],
      [400, { message: quoted }, { outcome: 'failed', reason: 'error', message: 'Codex ended with an error.' }],
      [429, { message: quoted, type: 'insufficient_quota', code: 'insufficient_quota' }, { outcome: 'failed', reason: 'usage_limit', message: 'The usage limit at OpenAI was reached.', resetsAt: null }],
    ] as const) {
      failure = { status, body: { error } }
      const { code, outputs } = await work()
      assert.equal(code, 1)
      assert.deepEqual(outputs, [{ end }])
    }
  })

  test('says who is signed in, takes a key without repeating it, and signs out', async () => {
    const status = async () => JSON.parse((await run(['node', '/app/account.ts'])).stdout) as object
    assert.deepEqual(await status(), { signedIn: true, kind: 'API billing', expiresAt: null })
    assert.equal((await run(['codex', 'logout'])).code, 0)
    assert.deepEqual(await status(), { signedIn: false, kind: 'none', expiresAt: null })
    // As the runner sends it: a line, and then nothing for as long as it lasts.
    const { code, stdout, stderr } = await run(['node', '/app/api-key.ts'], `${secret}\n`)
    assert.equal(code, 0, stderr)
    assert.ok(!`${stdout}${stderr}`.includes(secret))
    assert.deepEqual(await status(), { signedIn: true, kind: 'API billing', expiresAt: null })
    // An attempt that comes to nothing leaves no earlier sign-in behind, which would look like its result.
    for (const { command } of Object.values(codexPrograms(image).signIn)) {
      await writeFile(join(home, 'auth.json'), credentials)
      assert.notEqual((await run(command)).code, 0, command.join(' '))
      assert.deepEqual(await status(), { signedIn: false, kind: 'none', expiresAt: null }, command.join(' '))
    }
    // If Codex cannot be asked, that must not look like nobody being signed in.
    await writeFile(join(home, 'auth.json'), 'broken')
    assert.equal((await run(['node', '/app/account.ts'])).code, 1)
  })
})
