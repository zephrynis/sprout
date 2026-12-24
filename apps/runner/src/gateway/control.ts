/**
 * What a Kubernetes pod tests its network limits with: see `wait.ts`. One program listens on two
 * ports. The policies of charts/sprout let every pod reach the first and only gateways the second,
 * and let anyone in to both. So a pod that reaches the first and not the second is held back by its
 * own limits, and not because something is down, slow or not connected yet.
 *
 * Whoever connects is let go at once. Nothing is read or said.
 */
import { createServer } from 'node:net'

export const openPort = 8090
export const shutPort = 8091

if (import.meta.main) {
  for (const port of [openPort, shutPort]) createServer((socket) => socket.on('error', () => {}).destroy()).listen(port, '0.0.0.0')
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))
}
