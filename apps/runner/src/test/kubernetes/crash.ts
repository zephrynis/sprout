import { Cluster } from '../../kubernetes/cluster.ts'

type Method = 'create' | 'delete'
interface Trap {
  when: 'before' | 'after'
  method: Method
  kind: string
  name: RegExp
  happened: () => void
}

const calls = ['create', 'delete', 'find', 'list', 'endPod', 'write'] as const
const dead = new WeakSet<Cluster>()
let trap: Trap | null = null

// Stays in place, because a runner that is dead has to remain so.
for (const method of calls) {
  const original = Cluster.prototype[method] as (...args: unknown[]) => Promise<unknown>
  const patched = async function (this: Cluster, ...args: unknown[]) {
    /** Never answers, and keeps nothing busy either. */
    const silence = new Promise<never>(() => {})
    if (dead.has(this)) return silence
    const [kind, name] = args as string[]
    const caught = trap?.method === method && trap.kind === kind && trap.name.test(name) ? trap : null
    if (caught) trap = null
    if (caught?.when === 'before') {
      dead.add(this)
      caught.happened()
      return silence
    }
    const result = await original.apply(this, args)
    if (caught) {
      dead.add(this)
      caught.happened()
    }
    return dead.has(this) ? silence : result
  }
  Object.assign(Cluster.prototype, { [method]: patched })
}

/**
 * The next runner to make this call stops dead just before or after it, as if its process had been
 * killed: it never calls the cluster again. Resolves once that has happened. Do not close that runner.
 */
export const crash = (when: Trap['when'], method: Method, kind: string, name: RegExp) =>
  new Promise<void>((happened) => (trap = { when, method, kind, name, happened }))
