/**
 * Runs in a Kubernetes pod before its program, which starts only once this has ended well. A new pod
 * can use the network freely until the cluster has applied its policies to it, for some tenths of a
 * second or longer. So this waits until the way out is shut and the gateway can be reached.
 *
 * That something cannot be reached proves nothing by itself: it can be down, or the pod's network
 * not ready. So this asks a control, which listens on one port that every pod may reach and on one
 * that this pod may not: see `control.ts`. Only if the first answers, before and after the second
 * did not, is it the policies that hold this pod back.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { reaches } from './reach.ts'

export interface WaitConfig {
  /** Null if the operator accepts that pods can get out directly. Then only `needed` counts. */
  limits: {
    /** As `address:port`, like all others here. Two ports of one program. */
    control: { open: string; shut: string }
    /** More that must not be reached. */
    shut: string[]
  } | null
  /** The gateway, if this pod has one. */
  needed: string | null
  timeoutMs: number
}

const config = JSON.parse(process.env.WAIT ?? '') as WaitConfig

async function isShut() {
  if (!config.limits) return true
  const { control, shut } = config.limits
  if (!(await reaches(control.open))) return false
  if ((await Promise.all([control.shut, ...shut].map((target) => reaches(target)))).includes(true)) return false
  return reaches(control.open)
}

const deadline = Date.now() + config.timeoutMs
// Twice in a row, so that one lost packet is not taken for a limit.
let good = 0
while (good < 2) {
  if (Date.now() > deadline) {
    console.log('The network limits of this pod did not take effect.')
    process.exit(1)
  }
  good = (config.needed === null || (await reaches(config.needed))) && (await isShut()) ? good + 1 : 0
  if (good < 2) await sleep(100)
}
process.exit(0)
