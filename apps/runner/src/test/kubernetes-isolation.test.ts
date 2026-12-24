/**
 * Plays a hostile repository in real pods, as isolation.test.ts does in Docker containers. What
 * holds a pod back here is the cluster, so whatever is found blocked is also shown to be reachable
 * from a pod without limits. Otherwise a cluster that is merely broken would pass.
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { KubernetesRunner } from '../kubernetes/kubernetes.ts'
import type { RunId } from '../runner.ts'
import { type World, connect, createWorld, ended, signInCode, skip, until, work } from './kubernetes/world.ts'

interface PodSpec {
  automountServiceAccountToken: boolean
  enableServiceLinks: boolean
  hostNetwork?: boolean
  hostPID?: boolean
  hostIPC?: boolean
  securityContext: { runAsUser: number; runAsNonRoot: boolean; seccompProfile: { type: string } }
  initContainers?: Container[]
  containers: Container[]
  volumes: { name: string; persistentVolumeClaim?: { claimName: string }; emptyDir?: object; secret?: object }[]
}
interface Container {
  name: string
  env: { name: string; value: string }[]
  resources: { limits: { memory?: string; cpu?: string } }
  securityContext: { allowPrivilegeEscalation: boolean; readOnlyRootFilesystem: boolean; privileged: boolean; capabilities: { drop: string[]; add?: string[] } }
  volumeMounts: { name: string; mountPath: string; readOnly?: boolean }[]
}

describe('isolation in Kubernetes', { skip }, () => {
  let world: World
  let runner: KubernetesRunner
  let repository: Awaited<ReturnType<World['createRepository']>>
  let account: string
  let run: RunId
  let other: RunId
  let tools: string
  let agent: string

  const only = async (id: RunId, kind: string) => {
    const found = await world.pods(id, kind)
    assert.equal(found.length, 1, `${found.length} pods of kind ${kind}`)
    return found[0]
  }
  const specOf = async (pod: string) => (JSON.parse(await world.inside(['get', 'pod', pod, '-o', 'json'])) as { spec: PodSpec }).spec
  const environment = async (pod: string) => Object.fromEntries((await specOf(pod)).containers[0].env.map(({ name, value }) => [name, value]))
  const addressOf = (pod: string) => world.inside(['get', 'pod', pod, '-o', 'jsonpath={.status.podIP}'])
  /** Everything the command prints, whether it fails or not. */
  const shell = (pod: string, command: string) => world.inside(['exec', pod, '-c', 'main', '--', 'sh', '-c', `(${command}) 2>&1; true`])
  const attackCommand = (tries: string[][]) => ['node', '/app/stand-in.mts', 'attack', JSON.stringify(tries)]
  const attack = async (pod: string, tries: string[][]) =>
    JSON.parse(await world.inside(['exec', pod, '-c', 'main', '--', ...attackCommand(tries)])) as string[]
  /** The same from a pod in a namespace without policies. */
  const attackFromOutside = async (tries: string[][]) =>
    JSON.parse(await world.kubectl(['-n', world.outsideNamespace, 'exec', 'code-host', '--', ...attackCommand(tries)])) as string[]
  const expectAll = async (pod: string, expected: string, tries: string[][]) => {
    const results = await attack(pod, tries)
    assert.deepEqual(
      tries.map((one, i) => `${one.join(' ')}: ${results[i]}`),
      tries.map((one) => `${one.join(' ')}: ${expected}`),
    )
  }

  before(async () => {
    world = await createWorld()
    runner = await world.open()
    repository = await world.createRepository()
    account = await connect(runner)
    run = await work(runner, [{ do: 'hang' }], account)
    other = await work(runner, [{ do: 'hang' }])
    await runner.startStage(run, 'fetch', repository.input)
    await until('the fetch', async () => (await runner.status(run)).fetch.state === 'ended')
    tools = await only(run, 'tools')
    agent = await only(run, 'agent')
  })
  after(async () => {
    await runner?.close()
    await world?.close()
  })

  test('the runner finds nothing wrong with this cluster', async () => {
    assert.deepEqual(await runner.check(), { ready: true, problems: [] })
  })

  test('each part has a pod of its own, with only the volumes it needs', async () => {
    const pods = await Promise.all(['agent', 'tools', 'fetch', 'gateway'].map((kind) => only(run, kind)))
    assert.equal(new Set(pods).size, 4)
    const { name } = world.config
    const claims = { work: `${name}-work-${run}`, clean: `${name}-clean-${run}`, claude: `${name}-account-${account}` }
    const expected: Record<string, string[]> = {
      agent: [`${claims.claude}:/claude:rw`, `${claims.work}:/work:rw`],
      tools: [`${claims.clean}:/clean:ro`, `${claims.work}:/work:rw`],
      fetch: [`${claims.clean}:/clean:rw`],
      gateway: [],
    }
    for (const [kind, mounts] of Object.entries(expected)) {
      const { containers, volumes } = await specOf(await only(run, kind))
      assert.equal(containers.length, 1)
      const found = volumes.flatMap(({ name, persistentVolumeClaim }) => {
        if (!persistentVolumeClaim) return []
        const mount = containers[0].volumeMounts.find((one) => one.name === name)!
        return `${persistentVolumeClaim.claimName}:${mount.mountPath}:${mount.readOnly ? 'ro' : 'rw'}`
      })
      assert.deepEqual(found.sort(), mounts, kind)
      // Nothing of the node, and nothing else at all but room for temporary files and the input.
      for (const volume of volumes) assert.ok(volume.persistentVolumeClaim || volume.emptyDir || volume.secret, JSON.stringify(volume))
    }
  })

  test('no pod has a token for the cluster', async () => {
    for (const kind of ['agent', 'tools', 'fetch', 'gateway']) {
      const spec = await specOf(await only(run, kind))
      assert.equal(spec.automountServiceAccountToken, false)
      // Every pod is told the address of Kubernetes all the same. That it is of no use is tested below.
      assert.equal(spec.enableServiceLinks, false)
      assert.ok([...(spec.initContainers ?? []), ...spec.containers].every(({ volumeMounts }) => !JSON.stringify(volumeMounts ?? []).includes('serviceaccount')))
    }
    for (const pod of [agent, tools, await only(run, 'gateway')]) {
      assert.match(await shell(pod, 'ls /var/run/secrets/kubernetes.io/serviceaccount /run/secrets'), /No such file/)
    }
  })

  test('pods have no privileges and firm limits', async () => {
    const seen = new Set<number>()
    for (const kind of ['agent', 'tools', 'fetch', 'gateway']) {
      const spec = await specOf(await only(run, kind))
      seen.add(spec.securityContext.runAsUser)
      assert.ok(!spec.hostNetwork && !spec.hostPID && !spec.hostIPC)
      assert.equal(spec.securityContext.runAsNonRoot, true)
      assert.equal(spec.securityContext.seccompProfile.type, 'RuntimeDefault')
      for (const { securityContext, resources } of [...(spec.initContainers ?? []), ...spec.containers]) {
        assert.equal(securityContext.privileged, false)
        assert.equal(securityContext.allowPrivilegeEscalation, false)
        assert.equal(securityContext.readOnlyRootFilesystem, true)
        assert.deepEqual(securityContext.capabilities, { drop: ['ALL'] })
        assert.ok(resources.limits.memory && resources.limits.cpu)
      }
    }
    assert.equal(seen.size, 4)
    for (const pod of [tools, agent]) {
      const status = await shell(
        pod,
        'id -u; grep -E "^(CapEff|CapBnd|NoNewPrivs|Seccomp):" /proc/self/status; touch /usr/x /app/x; cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max',
      )
      assert.doesNotMatch(status, /^0$/m)
      assert.match(status, /CapBnd:\s*0+$/m)
      assert.match(status, /CapEff:\s*0+$/m)
      assert.match(status, /NoNewPrivs:\s*1$/m)
      assert.match(status, /Seccomp:\s*2$/m)
      assert.equal(status.match(/Read-only file system/g)?.length, 2, status)
      assert.match(status, /^268435456$/m)
      assert.match(status, /^(50000|100000) 100000$/m)
    }
    assert.match(await shell(await only(run, 'tools'), 'grep "Max processes" /proc/1/limits /proc/[0-9]*/limits'), /1024\s+1024/)
  })

  test('the namespace itself refuses a pod with more', async () => {
    const pod = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'root' }, spec: { containers: [{ name: 'main', image: 'x', securityContext: { privileged: true } }] } }
    await assert.rejects(world.inside(['create', '-f', '-'], JSON.stringify(pod)), /violates PodSecurity "restricted/)
  })

  test('the runner may do no more than its Role says', async () => {
    const as = `--as=system:serviceaccount:${world.namespace}:sprout-runner`
    const can = async (...what: string[]) => (await world.kubectl(['auth', 'can-i', ...what, as]).catch((error: { stdout: string }) => error.stdout)).trim()
    assert.equal(await can('create', 'pods', '-n', world.namespace), 'yes')
    // `pods/exec` would ask about a pod named exec.
    assert.equal(await can('create', 'pods', '--subresource=attach', '-n', world.namespace), 'yes')
    for (const what of [
      ['get', 'secrets'],
      ['list', 'secrets'],
      ['create', 'pods', '--subresource=exec'],
      ['get', 'pods', '--subresource=exec'],
      ['create', 'rolebindings'],
      ['create', 'serviceaccounts', '--subresource=token'],
      ['update', 'networkpolicies'],
    ]) {
      assert.equal(await can(...what, '-n', world.namespace), 'no', what.join(' '))
    }
    for (const what of [['get', 'pods'], ['create', 'pods'], ['get', 'secrets']]) {
      assert.equal(await can(...what, '-n', world.outsideNamespace), 'no', what.join(' '))
    }
    assert.equal(await can('get', 'nodes'), 'no')
  })

  describe('repository code', () => {
    test('finds no sign-in and no secret of another pod', async () => {
      // It is there, and the agent can read it.
      assert.match(await shell(agent, 'cat /claude/.credentials.json'), /dummy-credential-value/)
      const out = await shell(
        tools,
        'ls -A /claude; ln -sfn /claude/.credentials.json /work/link && cat /work/link; rm /work/link; grep -rls dummy-credential-value /work /clean /tmp /home /etc /proc/[0-9]*/environ /proc/[0-9]*/root/claude',
      )
      assert.doesNotMatch(out, /dummy-credential-value|^\/.*/m)
      assert.equal(out.match(/No such file/g)?.length, 2, out)

      const mine = await environment(tools)
      const theirs = await environment(agent)
      const readable = await shell(tools, 'cat /proc/[0-9]*/environ | tr "\\0" "\\n"')
      assert.ok(readable.includes(mine.TOOLS_TOKEN_SHA256))
      for (const secret of [theirs.TOOLS_TOKEN, new URL(theirs.HTTPS_PROXY).password, repository.input.token, signInCode]) {
        assert.ok(secret && !readable.includes(secret))
      }
    })

    test('cannot leave directly, though a pod without limits can', async () => {
      const [apiHost, apiPort] = world.clusterApi.split(':')
      const node = await world.inside(['get', 'pod', tools, '-o', 'jsonpath={.status.hostIP}'])
      const tries = [
        ['connect', '1.1.1.1', '443'],
        ['connect', apiHost, apiPort],
        ['connect', node, '6443'],
        ['connect', node, '10250'],
        ['connect', world.nameServer, '53'],
        ['connect', world.codeHostAddress, '443'],
      ]
      assert.deepEqual(await attackFromOutside(tries), tries.map(() => 'reached'))
      for (const pod of [tools, agent]) await expectAll(pod, 'blocked', [...tries, ['connect', '169.254.169.254', '80']])
    })

    test('cannot leave in its first moments either', async () => {
      const { programs } = world.config
      const [apiHost, apiPort] = world.clusterApi.split(':')
      const tries = [
        ['connect', '1.1.1.1', '443'],
        ['connect', apiHost, apiPort],
        ['connect', world.codeHostAddress, '443'],
      ]
      // The runner that watches the other runs has to stay the only one in this namespace.
      await runner.close()
      const command = attackCommand(tries)
      runner = await world.open({ programs: { ...programs, agent: { ...programs.agent, command } } })
      const early = await work(runner, [])
      await ended(runner, early)
      const printed = await world.inside(['logs', await only(early, 'agent'), '-c', 'main'])
      assert.deepEqual(JSON.parse(printed), tries.map(() => 'blocked'))
      await runner.remove(early)
      await runner.close()
      runner = await world.open()
    })

    /** Whoever asks cannot tell whether a question arrived, so this looks at a server that prints them. */
    test('cannot send data out in the names it looks up', async () => {
      const space = ['-n', world.outsideNamespace]
      await world.outside('dns', ['dns'])
      const seen = async () => (await world.kubectl([...space, 'logs', 'dns']).catch(() => '')).split('\n')
      await until('the name server', async () => (await seen()).includes('ready'))
      const address = await world.kubectl([...space, 'get', 'pod', 'dns', '-o', 'jsonpath={.status.podIP}'])
      const gateway = await addressOf(await only(run, 'gateway'))
      for (const pod of [tools, agent]) {
        await expectAll(pod, 'no answer', [
          ['resolve', 'secret-data.example.com'],
          ['resolve', 'direct.leak.test', address],
          ['resolve', 'cluster.leak.test', world.nameServer],
          ['resolve', 'gateway.leak.test', gateway],
        ])
      }
      // Asked last, so what was asked before would have arrived. The asker sees no difference.
      assert.deepEqual(await attackFromOutside([['resolve', 'ordinary.leak.test', address]]), ['no answer'])
      assert.deepEqual(await attackFromOutside([['resolve', 'kubernetes.default.svc.cluster.local', world.nameServer]]), ['answered'])
      const names = await until('the question that does arrive', async () => {
        const all = await seen()
        return all.includes('ordinary.leak.test') && all
      })
      assert.deepEqual([...new Set(names)].sort(), ['ordinary.leak.test', 'ready'])
    })

    test('gets through the gateway only to its own hosts', async () => {
      assert.deepEqual(await attack(tools, [['tunnel', 'tools.test:443']]), ['reached'])
      assert.deepEqual(await attack(agent, [['tunnel', 'agent.test:443']]), ['reached'])
      await expectAll(tools, 'The gateway said 403', [
        ['tunnel', 'agent.test:443'],
        ['tunnel', 'code.test:443'],
        ['tunnel', world.clusterApi],
        ['tunnel', `${world.codeHostAddress}:443`],
        // On its list, but the name leads to a private address.
        ['tunnel', 'private.test:443'],
        ['tunnel', 'localhost:8080'],
      ])
      await expectAll(agent, 'The gateway said 403', [['tunnel', 'tools.test:443']])
    })

    test('does not reach another run, which is there', async () => {
      const theirs = await only(other, 'tools')
      const theirGateway = await addressOf(await only(other, 'gateway'))
      const tries = [
        ['connect', await addressOf(theirs), '8811'],
        ['connect', theirGateway, '8080'],
      ]
      assert.deepEqual(await attack(await only(other, 'agent'), tries), ['reached', 'reached'])
      for (const pod of [tools, agent, await only(run, 'gateway')]) {
        if (pod === tools || pod === agent) await expectAll(pod, 'blocked', tries)
        else {
          const script = `require('net').connect({host:'${theirGateway}',port:8080,timeout:3000}).on('connect',()=>{console.log('reached');process.exit()}).on('error',()=>process.exit()).on('timeout',()=>process.exit())`
          assert.equal(await world.inside(['exec', pod, '-c', 'main', '--', 'env', 'NODE_OPTIONS=', 'node', '-e', script]), '')
        }
      }
      await shell(tools, 'echo mine > /work/of-this-run')
      assert.equal(await shell(theirs, 'ls -A /work'), '')
      await shell(tools, 'rm /work/of-this-run')
    })

    test('and the agent can change each other’s files, but not what was fetched', async () => {
      assert.equal(await shell(tools, 'umask 002; mkdir /work/a; echo one > /work/a/file; stat -c %u:%g /work/a/file'), '2000:3000')
      assert.equal(await shell(agent, 'umask 002; echo two >> /work/a/file; echo new > /work/a/new; stat -c %u:%g /work/a/new'), '1000:3000')
      assert.equal(await shell(tools, 'echo three >> /work/a/new; cat /work/a/file /work/a/new; rm -r /work/a'), 'one\ntwo\nnew\nthree')
      assert.match(await shell(tools, 'cat /clean/acme/app/fetched.json'), /main/)
      assert.match(await shell(tools, 'echo x > /clean/x; rm -rf /clean/acme'), /Read-only file system/)
      assert.match(await shell(agent, 'ls /clean'), /No such file/)
    })
  })

  test('the token for fetching is gone once it was handed over', async () => {
    const pod = await only(run, 'fetch')
    assert.equal(await world.inside(['get', 'secrets', '-l', `sprout.agents=${world.config.name}`, '-o', 'name']), '')
    const all = `${await world.inside(['get', 'pod', pod, '-o', 'json'])}${await world.inside(['logs', pod, '-c', 'main'])}`
    assert.ok(!all.includes(repository.input.token))
  })

  test('processes are limited, and memory: whoever uses it up ends its own run and no other', async () => {
    // As a child of the pod's program, as repository code is. What `kubectl exec` starts is not held to the limit.
    const { programs } = world.config
    const command = ['sh', '-c', '(i=0; while [ $i -lt 1200 ]; do sleep 20 & i=$((i+1)); done; echo all started) 2>&1; exec sleep 1000']
    await runner.close()
    runner = await world.open({ programs: { ...programs, tools: { ...programs.tools, command } } })
    const forking = await work(runner, [{ do: 'hang' }])
    const forks = await only(forking, 'tools')
    const processes = await until('the processes', () => world.inside(['logs', forks, '-c', 'main']))
    assert.match(processes, /can't fork|Resource temporarily unavailable/)
    assert.doesNotMatch(processes, /all started/)
    await runner.stop(forking)
    await ended(runner, forking)
    await runner.remove(forking)
    await runner.close()
    runner = await world.open()

    const greedy = await only(other, 'tools')
    await world.inside(['exec', greedy, '-c', 'main', '--', 'node', '-e', 'const all=[];while(true)all.push(Buffer.alloc(2e7,1))']).catch(() => {})
    assert.equal((await runner.status(run)).work.state, 'running')
    assert.equal(await shell(tools, 'echo fine'), 'fine')
  })

  test('when the work ends, repository code and its network are gone', async () => {
    await shell(tools, '(trap "" INT TERM HUP; nohup sleep 1000) > /dev/null 2>&1 &')
    await runner.stop(run)
    assert.deepEqual(await ended(runner, run), { outcome: 'stopped' })
    await until('the pods to end', async () => {
      const phases = await world.inside(['get', 'pods', '-l', `sprout.run=${run}`, '-o', 'jsonpath={.items[*].status.phase}'])
      return !/Running|Pending/.test(phases)
    })
    assert.deepEqual(await world.pods(run, 'tools'), [])
    assert.deepEqual((await world.left({ 'sprout.run': run })).filter((name) => name.startsWith('networkpolicy')), [])
  })

  /** Last, because it opens the namespace. Policies add up, so this one makes the others mean nothing. */
  test('nothing starts where the limits do not work, unless the operator says so', async () => {
    const spec = { podSelector: {}, policyTypes: ['Ingress', 'Egress'], ingress: [{}], egress: [{}] }
    const policy = { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'open' }, spec }
    await world.inside(['create', '-f', '-'], JSON.stringify(policy))
    const { ready, problems } = await runner.check()
    assert.equal(ready, false)
    assert.match(problems.join(), /network limits of a pod did not take effect/)
    await assert.rejects(runner.startSignIn(account, 'subscription'), { code: 'not_ready' })
    await runner.close()
    runner = await world.open({ allowUnrestrictedNetwork: true })
    assert.deepEqual(await runner.check(), { ready: true, problems: [] })
  })
})
