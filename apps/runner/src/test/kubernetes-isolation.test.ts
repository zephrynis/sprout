/**
 * Plays a hostile repository in real pods, as isolation.test.ts does in Docker containers. What
 * holds a pod back here is the cluster, so whatever is found blocked is also shown to be reachable
 * from a pod without limits. Otherwise a cluster that is merely broken would pass.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import type { KubernetesRunner } from '../kubernetes/kubernetes.ts'
import type { RunId } from '../runner.ts'
import { withAgentPrograms } from './agents.ts'
import { type World, connect, createWorld, ended, say, signInCode, skip, until, work } from './kubernetes/world.ts'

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
  /** What each pod tests its limits with. */
  let control: string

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

  /** What Node's own fetch gets there, as a program of the repository would use it. */
  const fetchFrom = async (pod: string, urls: string[]) => {
    const script = `Promise.all(${JSON.stringify(urls)}.map((url)=>fetch(url,{method:'HEAD'}).then((r)=>r.status,(e)=>e.cause?.code??e.message))).then((all)=>console.log(JSON.stringify(all)))`
    return JSON.parse(await world.inside(['exec', pod, '-c', 'main', '--', 'node', '-e', script])) as unknown[]
  }
  /** The same with plain requests, which Node's own fetch would put into a tunnel. */
  const getFrom = async (pod: string, urls: string[]) => {
    const script = `Promise.all(${JSON.stringify(urls)}.map((url)=>new Promise((done)=>require('http').get(url,(r)=>done(r.statusCode)).on('error',(e)=>done(e.code))))).then((all)=>{console.log(JSON.stringify(all));process.exit()})`
    return JSON.parse(await world.inside(['exec', pod, '-c', 'main', '--', 'node', '-e', script])) as unknown[]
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
    control = await world.inside(['get', 'pods', '-l', 'app.kubernetes.io/component=network-control', '-o', 'jsonpath={.items[0].status.podIP}'])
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
      // Commits that wait to be checked. Neither the agent nor repository code has this volume.
      gateway: [`${name}-drop-${run}:/drop:rw`],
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
        ['connect', control, '8091'],
      ]
      assert.deepEqual(await attackFromOutside(tries), tries.map(() => 'reached'))
      // Of the control, the other port is the only difference.
      for (const pod of [tools, agent]) assert.deepEqual(await attack(pod, [['connect', control, '8090']]), ['reached'])
      for (const pod of [tools, agent]) await expectAll(pod, 'blocked', [...tries, ['connect', '169.254.169.254', '80']])
    })

    test('cannot leave in its first moments either', async () => {
      const [apiHost, apiPort] = world.clusterApi.split(':')
      const tries = [
        ['connect', '1.1.1.1', '443'],
        ['connect', apiHost, apiPort],
        ['connect', world.codeHostAddress, '443'],
      ]
      // The runner that watches the other runs has to stay the only one in this namespace.
      await runner.close()
      const command = attackCommand(tries)
      runner = await world.open(withAgentPrograms(world.config, { agent: { ...world.config.agents.claude.programs.agent, command } }))
      const early = await work(runner, [])
      await ended(runner, early)
      const printed = await world.inside(['logs', await only(early, 'agent'), '-c', 'main'])
      assert.deepEqual(JSON.parse(printed), tries.map(() => 'blocked'))
      await runner.remove(early)

      // The same where the limits take long to come. Until then the pod can get out, and does not start.
      const shut = await world.letOut('agent')
      const late = randomUUID()
      const starting = runner.startStage(late, 'work', { account: await connect(runner), prompt: say([]) })
      starting.catch(() => {})
      const waiting = await until('the pod', async () => (await world.pods(late, 'agent'))[0])
      const state = (what: string) => world.inside(['get', 'pod', waiting, '-o', `jsonpath={.status.${what}}`])
      await until('it to wait', () => state('initContainerStatuses[0].state.running.startedAt'))
      const script = `require('net').connect({host:'${apiHost}',port:${apiPort},timeout:3000}).on('connect',()=>{console.log('reached');process.exit()}).on('error',()=>process.exit()).on('timeout',()=>process.exit())`
      for (let i = 0; i < 8; i++) {
        assert.equal(await world.inside(['exec', waiting, '-c', 'wait', '--', 'node', '-e', script]), 'reached')
        assert.equal(await state('containerStatuses[0].state.waiting.reason'), 'PodInitializing')
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      await shut()
      await starting
      await ended(runner, late)
      assert.deepEqual(JSON.parse(await world.inside(['logs', waiting, '-c', 'main'])), tries.map(() => 'blocked'))
      await runner.remove(late)
      await runner.close()
      runner = await world.open()
    })

    test('does not start because what it must not reach happens to be down', async () => {
      await runner.close()
      // Nothing answers there, so that it cannot be reached says nothing.
      runner = await world.open({ clusterAddresses: ['192.0.2.1:443'] })
      const shut = await world.letOut('agent')
      const account = await connect(runner)
      await assert.rejects(runner.startStage(randomUUID(), 'work', { account, prompt: say([]) }), /network limits of a pod did not take effect/)
      await shut()
      // Nor does anything start without the control.
      const scale = (replicas: number) => world.inside(['scale', 'deployment/sprout-runner-control', `--replicas=${replicas}`, '--timeout=60s'])
      await scale(0)
      await until('the control to be gone', async () => (await world.inside(['get', 'pods', '-l', 'app.kubernetes.io/component=network-control', '-o', 'name'])) === '')
      await assert.rejects(runner.startStage(randomUUID(), 'work', { account, prompt: say([]) }), /tested with is not running/)
      await scale(1)
      await world.inside(['rollout', 'status', 'deployment/sprout-runner-control', '--timeout=60s'])
      control = await world.inside(['get', 'pods', '-l', 'app.kubernetes.io/component=network-control', '-o', 'jsonpath={.items[0].status.podIP}'])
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

    test('reaches the internet through the gateway, and the agent does not', async () => {
      const outside = [['tunnel', 'registry.npmjs.org:443'], ['tunnel', '1.1.1.1:443']]
      await expectAll(tools, 'reached', [...outside, ['tunnel', 'tools.test:443']])
      assert.deepEqual(await fetchFrom(tools, ['https://registry.npmjs.org/hono', 'http://registry.npmjs.org/hono']), [200, 200])
      assert.deepEqual(await attack(agent, [['tunnel', 'agent.test:443']]), ['reached'])
      await expectAll(agent, 'The gateway said 403', [...outside, ['tunnel', 'tools.test:443']])
    })

    test('reaches nothing of the cluster and nothing private through the gateway', async () => {
      const node = await world.inside(['get', 'pod', tools, '-o', 'jsonpath={.status.hostIP}'])
      const hosts = [
        world.clusterApi,
        'kubernetes.default.svc.cluster.local:443',
        `${world.nameServer}:53`,
        `${node}:6443`,
        `${node}:10250`,
        // A service and its pod in another namespace, by name and by address.
        `code-host.${world.outsideNamespace}.svc.cluster.local:8080`,
        `${world.codeHostAddress}:443`,
        // The control, which gateways can reach.
        `${control}:8091`,
        `${await addressOf(await only(run, 'gateway'))}:8080`,
        `${await addressOf(await only(other, 'gateway'))}:8080`,
        `${await addressOf(await only(other, 'tools'))}:8811`,
        '169.254.169.254:80',
        '168.63.129.16:80',
        // On its list, but the name leads to a private address.
        'private.test:443',
        'agent.test:443',
        'code.test:443',
      ]
      await expectAll(tools, 'The gateway said 403', [...hosts, 'localhost:8080', '127.0.0.1:8080', '2130706433:8080', '[::1]:8080'].map((host) => ['tunnel', host]))
      assert.deepEqual(await getFrom(tools, hosts.map((host) => `http://${host}/`)), hosts.map(() => 403), hosts.join())
    })

    test('with a list, reaches only what is on it', async () => {
      // The runner that watches the other runs has to stay the only one in this namespace.
      await runner.close()
      runner = await world.open({ openInternet: false })
      assert.deepEqual(await runner.check(), { ready: true, problems: [] })
      const listed = await work(runner, [{ do: 'hang' }])
      const theirs = await only(listed, 'tools')
      assert.deepEqual(await attack(theirs, [['tunnel', 'tools.test:443']]), ['reached'])
      await expectAll(theirs, 'The gateway said 403', ['registry.npmjs.org:443', '1.1.1.1:443', 'agent.test:443', 'private.test:443'].map((host) => ['tunnel', host]))
      assert.deepEqual(await getFrom(theirs, ['http://registry.npmjs.org/hono']), [403])
      await runner.remove(listed)
      await runner.close()
      runner = await world.open()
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

  test('runs that use up their processes at the same time leave enough for others', async () => {
    // As a child of the pod's program, as repository code is. It says how far it got, and keeps them.
    const { programs } = world.config
    const fill = 'mkfifo /tmp/wait; exec 3<>/tmp/wait; (i=0; while [ $i -lt 4096 ]; do read -r x <&3 & i=$((i+1)); echo $i; done; echo all started) 2>&1; read -r x <&3'
    await runner.close()
    runner = await world.open({ programs: { ...programs, tools: { ...programs.tools, command: ['sh', '-c', fill] } } })
    const accounts = [await connect(runner), await connect(runner)]
    const forking = await Promise.all(accounts.map((one) => work(runner, [{ do: 'hang' }], one)))
    const pods = await Promise.all(forking.map((one) => only(one, 'tools')))
    const counts = await Promise.all(
      pods.map((pod) =>
        until('the processes', async () => {
          const printed = await world.inside(['logs', pod, '-c', 'main'])
          assert.doesNotMatch(printed, /all started/)
          return /can't fork|Resource temporarily unavailable/.test(printed) && Math.max(...printed.match(/^\d+$/gm)!.map(Number))
        }),
      ),
    )
    // The cluster of the tests allows 1024 for each pod. A limit that they share would not let both get this far.
    for (const count of counts) assert.ok(count > 900 && count <= 1024, counts.join())
    // Both still hold all of them, and a third of the same user gets its own.
    for (const pod of pods) await assert.rejects(world.inside(['exec', pod, '-c', 'main', '--', 'sh', '-c', 'sleep 0 & wait']))
    assert.equal(await shell(tools, 'i=0; while [ $i -lt 200 ]; do sleep 1 & i=$((i+1)); done; wait; echo fine'), 'fine')
    for (const one of forking) {
      assert.equal((await runner.status(one)).work.state, 'running')
      await runner.remove(one)
    }
    await runner.close()
    runner = await world.open()
  })

  test('without a limit for each pod, the user is held to one that runs share', async () => {
    const limits = (pod: string) => shell(pod, 'grep -h "Max processes" /proc/[0-9]*/limits')
    assert.doesNotMatch(await limits(tools), /1024\s+1024/)
    await runner.close()
    runner = await world.open({ allowSharedProcessLimit: true })
    const shared = await work(runner, [{ do: 'hang' }])
    assert.match(await limits(await only(shared, 'tools')), /1024\s+1024/)
    await runner.remove(shared)
    await runner.close()
    runner = await world.open()
  })

  test('whoever uses up its memory ends its own run and no other', async () => {
    const greedy = await only(other, 'tools')
    const restarts = () => world.inside(['get', 'pod', tools, '-o', 'jsonpath={.metadata.uid} {.status.containerStatuses[0].state.running.startedAt}'])
    const before = await restarts()
    const killed = world.inside(['wait', `pod/${greedy}`, '--for=jsonpath={.status.containerStatuses[0].state.terminated.reason}=OOMKilled', '--timeout=60s'])
    const fill = "const all=[];for(let i=1;;i++){all.push(Buffer.alloc(2e7,1));require('fs').writeSync(1,i*20+'\\n')}"
    const { stdout = '' } = await world.inside(['exec', greedy, '-c', 'main', '--', 'node', '-e', fill]).then(
      () => assert.fail('It got all the memory it wanted.'),
      (error: { stdout?: string }) => error,
    )
    // It got most of its 256 MB, and was ended for that and nothing else.
    const got = Math.max(...stdout.trim().split('\n').map(Number))
    assert.ok(got >= 100 && got <= 260, stdout)
    await killed
    assert.deepEqual(await ended(runner, other), {
      outcome: 'failed',
      reason: 'error',
      message: 'The container that runs commands ran out of memory.',
    })
    // The neighbour is the same container as before, and can still use its own memory.
    assert.equal((await runner.status(run)).work.state, 'running')
    assert.equal(await restarts(), before)
    assert.equal(await shell(tools, `node -e "console.log(Buffer.alloc(1e8,1).length)"`), '100000000')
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
