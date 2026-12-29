/** What charts/sprout makes of its values. Needs only the `helm` program and no cluster. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const chart = fileURLToPath(new URL('../../../../charts/sprout', import.meta.url))

/** Without it the tests are skipped, but never in CI, where nobody would notice. */
const skip = await run('helm', ['version']).then(
  () => false as const,
  (error: Error) => {
    if (process.env.CI) throw error
    return 'There is no helm'
  },
)

const render = async (release: string, ...values: string[]) => {
  const { stdout } = await run('helm', ['template', release, chart, '--namespace', 'here', ...values.flatMap((value) => ['--set', value])])
  return stdout.split(/^---$/m).filter((one) => /^kind:/m.test(one))
}
const agents = ['agents.enabled=true', 'agents.claudeImage=claude:1']
const named = (all: string[], kind: string, name: string) => {
  const found = all.filter((one) => new RegExp(`^kind: ${kind}$`, 'm').test(one) && new RegExp(`^  name: ${name}$`, 'm').test(one))
  assert.equal(found.length, 1, `${kind} ${name}`)
  return found[0]
}

describe('the chart', { skip }, () => {
  test('without agents has nothing of them', async () => {
    const all = await render('sprout')
    assert.ok(all.length > 5)
    for (const one of all) assert.doesNotMatch(one, /agents|runner|^kind: (Namespace|NetworkPolicy|Role|RoleBinding|ServiceAccount)$/im)
  })

  test('with agents keeps what shuts them in, the namespace, attachments and the database password, and no more', async () => {
    const all = await render('sprout', ...agents)
    const kept = all.filter((one) => one.includes('helm.sh/resource-policy: keep')).map((one) => /^kind: (.*)$/m.exec(one)![1])
    // The Secret is that of the database, which stays too.
    assert.deepEqual(kept.sort(), ['Namespace', 'NetworkPolicy', 'PersistentVolumeClaim', 'Secret'])
    const shut = named(all, 'NetworkPolicy', 'sprout-runner-default')
    assert.match(shut, /helm\.sh\/resource-policy: keep/)
    assert.match(shut, /^spec:\n  podSelector: \{\}\n  policyTypes: \[Ingress, Egress\]\s*$/m)
  })

  test('has Codex only if it is given an image', async () => {
    const images = (all: string[]) => named(all, 'DaemonSet', 'sprout-runner-images')
    const without = await render('sprout', ...agents)
    assert.doesNotMatch(images(without), /codex/)
    assert.match(without.join('\n'), /codexImage\\*":\\*"\\*"/)
    const all = await render('sprout', ...agents, 'agents.codexImage=codex:1')
    assert.match(images(all), /- name: codex\n\s+image: codex:1\n/)
    assert.match(images(all), /- name: claude\n\s+image: claude:1\n/)
    assert.match(all.join('\n'), /codexImage\\*":\\*"codex:1/)
  })

  test('names the runner, and with it all that it makes, after the release', async () => {
    for (const [release, name] of [
      ['sprout', 'sprout-runner'],
      ['other', 'other-sprout-runner'],
    ]) {
      const runner = named(await render(release, ...agents), 'Deployment', name)
      assert.match(runner, new RegExp(`- name: SPROUT_RUNNER_NAME\\n\\s+value: ${name}\\n`))
    }
    // It is the value of a label too, which can have 63 characters.
    const long = (await render('r'.repeat(53), ...agents)).join('\n')
    assert.ok(/SPROUT_RUNNER_NAME\n\s+value: (.*)/.exec(long)![1].length <= 63)
  })

  test('takes all of its own images from one version, and has the nodes fetch those of agents', async () => {
    const all = await render('sprout', ...agents, 'imageTag=sha-1234567', 'api.image.tag=other')
    const own = [...all.join('\n').matchAll(/ghcr\.io\/zephrynis\/([a-z-]+):([\w.-]+)/g)].map(([, name, tag]) => `${name}:${tag}`)
    assert.deepEqual([...new Set(own)].sort(), [
      'sprout-agents-gateway:sha-1234567',
      'sprout-agents-git:sha-1234567',
      'sprout-agents-tools:sha-1234567',
      'sprout-api:other',
      'sprout-runner:sha-1234567',
      'sprout-web:sha-1234567',
    ])
    const fetched = named(all, 'DaemonSet', 'sprout-runner-images')
    for (const image of ['claude:1', 'sprout-agents-gateway:', 'sprout-agents-git:', 'sprout-agents-tools:']) assert.ok(fetched.includes(image), image)
    const without = await render('sprout', ...agents, 'agents.pods.prepullImages=false')
    assert.ok(!without.some((one) => /^kind: DaemonSet$/m.test(one)))
  })

  test('lets commands reach the internet unless told otherwise, and then the npm registry', async () => {
    const settings = async (...values: string[]) => {
      const runner = named(await render('sprout', ...agents, ...values), 'Deployment', 'sprout-runner')
      const [, text] = /SPROUT_RUNNER_SETTINGS\n\s+value: (.*)/.exec(runner)!
      const { openInternet, toolsHosts, blockedAddresses } = JSON.parse(JSON.parse(text) as string) as Record<string, unknown>
      return { openInternet, toolsHosts, blockedAddresses }
    }
    const usual = { openInternet: true, toolsHosts: ['registry.npmjs.org:443'], blockedAddresses: [] }
    assert.deepEqual(await settings(), usual)
    assert.deepEqual(await settings('agents.network.openInternet=false'), { ...usual, openInternet: false })
    assert.deepEqual(await settings('agents.network.blockedAddresses={1.2.3.0/24}'), { ...usual, blockedAddresses: ['1.2.3.0/24'] })
    // As with the values of an earlier version, which helm keeps with --reuse-values.
    assert.deepEqual(await settings('agents.network.openInternet=null', 'agents.network.blockedAddresses=null'), usual)
  })
})
