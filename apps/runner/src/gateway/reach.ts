import { connect } from 'node:net'

/** Whether something takes a connection at `address:port`. */
export const reaches = (target: string, timeout = 1000) =>
  new Promise<boolean>((resolve) => {
    const colon = target.lastIndexOf(':')
    const socket = connect({ host: target.slice(0, colon), port: Number(target.slice(colon + 1)), timeout })
    const done = (reached: boolean) => {
      socket.destroy()
      resolve(reached)
    }
    socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false))
  })
