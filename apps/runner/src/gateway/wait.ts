/**
 * Runs in a Kubernetes pod before its program, which starts only once this has ended well. A new pod
 * can use the network freely until the cluster has applied its policies to it, for some tenths of a
 * second or longer. So this waits until the way out is shut and the gateway can be reached.
 */
import { connect } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

export interface WaitConfig {
  /** Addresses that are certainly up and must not be reached, as `address:port`. */
  shut: string[]
  /** The gateway, if this pod has one. */
  open: string | null
  timeoutMs: number
}

const config = JSON.parse(process.env.WAIT ?? '') as WaitConfig

const reaches = (target: string) =>
  new Promise<boolean>((resolve) => {
    const colon = target.lastIndexOf(':')
    const socket = connect({ host: target.slice(0, colon), port: Number(target.slice(colon + 1)), timeout: 1000 })
    const done = (reached: boolean) => {
      socket.destroy()
      resolve(reached)
    }
    socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false))
  })

const deadline = Date.now() + config.timeoutMs
// Twice in a row, because a single attempt can also fail for another reason.
let good = 0
while (good < 2) {
  if (Date.now() > deadline) {
    console.log('The network limits of this pod did not take effect.')
    process.exit(1)
  }
  const [open, ...shut] = await Promise.all([config.open ? reaches(config.open) : true, ...config.shut.map(reaches)])
  good = open && !shut.includes(true) ? good + 1 : 0
  if (good < 2) await sleep(100)
}
process.exit(0)
