/**
 * Loaded before the gateway in gateway.test.ts, in place of the network. Names lead where NAMES says,
 * one answer after the other and then the last again. Connections to an address in ROUTES go to that
 * local port, and all others fail. Each is printed, so that a test sees which were tried.
 */
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'

const names = JSON.parse(process.env.NAMES)
const routes = JSON.parse(process.env.ROUTES)
const print = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)

const { lookup } = dns
dns.lookup = async (name, options) => {
  const answers = names[name]
  if (!answers) return lookup(net.isIP(name) ? name : 'unknown.invalid', options)
  return { address: answers.length > 1 ? answers.shift() : answers[0], family: 4 }
}

const { connect } = net
net.connect = ({ host, port, ...options }) => {
  print({ dialled: `${host}:${port}` })
  // Port 1 of this machine, where nothing listens.
  return connect({ ...options, host: '127.0.0.1', port: routes[`${host}:${port}`] ?? 1 })
}

// Any free port, only for this machine.
const { listen } = net.Server.prototype
net.Server.prototype.listen = function (_port, _host, done) {
  return listen.call(this, 0, '127.0.0.1', () => {
    print({ port: this.address().port })
    done()
  })
}
syncBuiltinESMExports()
