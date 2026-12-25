/**
 * Test support: a code host that is real git behind HTTP: `node git-host.mts <folder> <token>`. It is
 * a process of its own, because checking and pushing block the one they run in.
 *
 * `plan.json` in the folder says what happens in the middle of a push, and `requests.jsonl` has every
 * request with its credentials.
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

const [, , folder, token] = process.argv

export interface Plan {
  /** `list`: before a push asks where the branches are. `receive`: before its commits are taken. */
  when: 'list' | 'receive'
  /** Lets this many such moments pass first. A push asks where the branches are twice. */
  skip?: number
  /** Answers with this status instead. */
  status?: number
  /** Commands of git to run in the repository at that moment. */
  run?: string[][]
  /** Takes the push, and then ends the connection without a word. */
  loseAnswer?: boolean
  /** Takes the push, and then keeps the connection open and says nothing. */
  hang?: boolean
  /** Sends every request there instead. */
  redirect?: string
}

const expected = `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`

createServer(async (request, response) => {
  const url = new URL(request.url!, 'http://host')
  appendFileSync(`${folder}/requests.jsonl`, `${JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null })}\n`)
  const planned = existsSync(`${folder}/plan.json`) ? (JSON.parse(readFileSync(`${folder}/plan.json`, 'utf8')) as Plan) : null
  if (planned?.redirect) return response.writeHead(302, { Location: `${planned.redirect}${request.url}` }).end()
  if (request.headers.authorization !== expected) return response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end()

  const isPush = url.searchParams.get('service') === 'git-receive-pack' || url.pathname.endsWith('/git-receive-pack')
  const moment = !isPush ? null : request.method === 'GET' ? 'list' : 'receive'
  let plan = planned?.when === moment ? planned : null
  if (plan?.status) return response.writeHead(plan.status).end()
  if (plan?.skip) writeFileSync(`${folder}/plan.json`, JSON.stringify({ ...plan, skip: plan.skip - 1 }))
  else if (plan) {
    rmSync(`${folder}/plan.json`)
    for (const args of plan.run ?? []) spawnSync('git', ['--git-dir', `${folder}/acme/website.git`, ...args], { stdio: 'inherit' })
  }

  const git = spawn('git', ['http-backend'], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: folder,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
      GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      REMOTE_USER: 'someone',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  git.stdin.on('error', () => {})
  request.pipe(git.stdin)
  const chunks: Buffer[] = []
  for await (const chunk of git.stdout) chunks.push(chunk as Buffer)
  if (plan?.skip) plan = null
  if (plan?.loseAnswer) return request.socket.destroy()
  if (plan?.hang) return
  const all = Buffer.concat(chunks)
  const end = all.indexOf('\r\n\r\n')
  const headers = all.toString('latin1', 0, end).split('\r\n').map((line) => line.split(/: (.*)/s).slice(0, 2) as [string, string])
  const status = headers.find(([name]) => name === 'Status')?.[1]
  response.writeHead(Number.parseInt(status ?? '200', 10), Object.fromEntries(headers.filter(([name]) => name !== 'Status')))
  response.end(all.subarray(end + 4))
}).listen(0, '127.0.0.1', function (this: { address(): unknown }) {
  console.log((this.address() as AddressInfo).port)
})