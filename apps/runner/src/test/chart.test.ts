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

  test('with agents keeps what shuts them in, and only that and the namespace', async () => {
    const all = await render('sprout', ...agents)
    const kept = all.filter((one) => one.includes('helm.sh/resource-policy: keep')).map((one) => /^kind: (.*)$/m.exec(one)![1])
    assert.deepEqual(kept.sort(), ['Namespace', 'NetworkPolicy'])
    const shut = named(all, 'NetworkPolicy', 'sprout-runner-default')
    assert.match(shut, /helm\.sh\/resource-policy: keep/)
    assert.match(shut, /^spec:\n  podSelector: \{\}\n  policyTypes: \[Ingress, Egress\]\s*$/m)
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
})
