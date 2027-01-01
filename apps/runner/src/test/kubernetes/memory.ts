/**
 * A cluster that only exists in memory, for what the runner decides by itself: which pods it asks
 * for, in which order, and what it makes of those it finds. Whether a cluster holds pods to that is
 * for the tests with a real one.
 */
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Kind } from '../../docker/docker.ts'
import { Cluster, ClusterError, type ConfigMap, type Pod, type Resource, isOver } from '../../kubernetes/cluster.ts'

type Labels = Record<string, string>

export interface PodSpec {
  automountServiceAccountToken: boolean
  securityContext: { runAsUser: number; runAsGroup: number; fsGroup?: number; supplementalGroups?: number[] }
  containers: { env: { name: string; value: string }[]; volumeMounts: { name: string; mountPath: string; readOnly?: boolean }[] }[]
  volumes: { name: string; persistentVolumeClaim?: { claimName: string; readOnly: boolean }; secret?: { secretName: string } }[]
}
interface Stored extends Resource {
  spec?: PodSpec
  data?: ConfigMap['data']
  stringData?: Record<string, string>
}
export type StoredPod = Pod & { spec: PodSpec }

/** What a program prints as it starts, and the code it ends with. Without one it goes on. */
export type Behaviour = (pod: StoredPod) => { prints?: object[]; ends?: number }

const now = () => new Date().toISOString()
const kindOf = (pod: Resource) => pod.metadata.labels?.['sprout.kind'] as Kind

export class Memory {
  readonly #all = new Map<string, Stored>()
  readonly #printed = new Map<string, string[]>()
  readonly behaviours: Partial<Record<Kind, Behaviour>>
  /** Every pod that was ever made, as it was asked for. */
  readonly made: StoredPod[] = []
  /** How long a pod takes to start, in milliseconds. */
  startsAfter: (kind: Kind) => number = () => 10
  /** What each pod got on standard input, by its name. */
  readonly inputs = new Map<string, unknown>()

  constructor(behaviours: Partial<Record<Kind, Behaviour>>) {
    this.behaviours = behaviours
  }

  /** From now on, every runner of this process uses this cluster. */
  use() {
    Object.assign(Cluster.prototype, {
      create: async (kind: string, name: string, labels: Labels, body: object) => structuredClone(this.create(kind, name, labels, body)),
      find: async (kind: string, name: string) => structuredClone(this.#all.get(`${kind}/${name}`) ?? null),
      list: async (kind: string, labels: Labels) => structuredClone(this.list(kind, labels)),
      delete: async (kind: string, name: string) => void this.#all.delete(`${kind}/${name}`),
      endPod: async (name: string) => this.end(name, 137, 'DeadlineExceeded'),
      write: async () => {},
      until: async (kind: string, name: string, holds: (found: unknown) => boolean, signal: AbortSignal) => {
        while (true) {
          signal.throwIfAborted()
          const found = structuredClone(this.#all.get(`${kind}/${name}`) ?? null)
          if (holds(found)) return found
          await sleep(5, null, { signal })
        }
      },
      logs: (name: string, options: { follow?: boolean; signal?: AbortSignal } = {}) => this.#logs(name, options),
      printsTooMuch: async (name: string, _max: object, signal: AbortSignal) => {
        for await (const _line of this.#logs(name, { follow: true, signal })) continue
        return false
      },
    })
  }

  create(kind: string, name: string, labels: Labels, body: object): Stored {
    const key = `${kind}/${name}`
    if (this.#all.has(key)) throw new ClusterError(409, `${key} is there already`)
    const metadata = { name, labels, uid: randomUUID(), resourceVersion: '1', creationTimestamp: now() }
    const made = { ...structuredClone(body), metadata, ...(kind === 'pods' && { status: { phase: 'Pending' } }) } as Stored
    this.#all.set(key, made)
    if (kind === 'pods') this.made.push(made as StoredPod)
    // Neither starts at once, as in a cluster.
    if (kind === 'pods' || kind === 'secrets') setTimeout(() => this.#start(name), kind === 'pods' ? this.startsAfter(kindOf(made)) : 10)
    return made
  }

  list(kind: string, labels: Labels) {
    return [...this.#all]
      .filter(([key, { metadata }]) => key.startsWith(`${kind}/`) && Object.entries(labels).every(([name, value]) => metadata.labels?.[name] === value))
      .map(([, one]) => one)
  }

  pods(kind: Kind) {
    return this.list('pods', { 'sprout.kind': kind }) as StoredPod[]
  }

  names(kind: string) {
    return this.list(kind, {}).map(({ metadata }) => metadata.name)
  }

  /** As if a node had been emptied. */
  lose(pod: string) {
    this.#all.delete(`pods/${pod}`)
  }

  print(pod: string, line: object) {
    this.#printed.set(pod, [...(this.#printed.get(pod) ?? []), JSON.stringify(line)])
  }

  end(name: string, exitCode: number, reason?: string) {
    const pod = this.#all.get(`pods/${name}`) as StoredPod | undefined
    if (!pod || isOver(pod)) return
    const startedAt = pod.status.containerStatuses?.[0]?.state?.running?.startedAt ?? null
    pod.status = {
      ...pod.status,
      phase: exitCode === 0 ? 'Succeeded' : 'Failed',
      reason,
      containerStatuses: startedAt ? [{ state: { terminated: { exitCode, startedAt, finishedAt: now() } } }] : [],
    }
  }

  /** Like a node: not without the Secret that the pod mounts. */
  #start(name: string) {
    const pod = this.#all.get(`pods/${name}`) as StoredPod | undefined
    if (!pod || pod.status.phase !== 'Pending') return
    const secret = pod.spec.volumes.find((volume) => volume.secret)?.secret?.secretName
    const input = secret && this.#all.get(`secrets/${secret}`)
    if (secret && !input) return
    // The Secret came first, and the pod is not ready for it yet.
    if (Date.now() - Date.parse(pod.metadata.creationTimestamp) < this.startsAfter(kindOf(pod)) - 5) return
    // As the programs read it, which is not only up to the first newline.
    if (input) this.inputs.set(name, JSON.parse(input.stringData?.line?.split(/[\n\u2028\u2029]/)[0] ?? 'null'))
    pod.status = { phase: 'Running', podIP: '10.0.0.1', containerStatuses: [{ state: { running: { startedAt: now() } } }] }
    const { prints = [], ends } = this.behaviours[kindOf(pod)]?.(pod) ?? {}
    for (const line of prints) this.print(name, line)
    if (ends !== undefined) this.end(name, ends)
  }

  async *#logs(name: string, { follow = false, signal }: { follow?: boolean; signal?: AbortSignal }) {
    for (let at = 0; ; ) {
      const pod = this.#all.get(`pods/${name}`) as StoredPod | undefined
      const isEnded = !pod || isOver(pod)
      for (const text of (pod ? (this.#printed.get(name) ?? []) : []).slice(at)) {
        at++
        yield { at: Date.now(), text }
      }
      if (!follow || isEnded || signal?.aborted) return
      await sleep(5)
    }
  }
}
