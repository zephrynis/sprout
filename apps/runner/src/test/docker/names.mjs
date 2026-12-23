/**
 * Loaded before the gateway in the tests, so that every name under `.test` leads to the stand-in
 * code host. That one listens on the host's side of the outer network, because containers on that
 * network cannot reach each other. It is the only difference from the real gateway image.
 */
import { readFileSync } from 'node:fs'
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'

const routes = readFileSync('/proc/net/route', 'utf8').split('\n').map((line) => line.split('\t'))
const gateway = routes.find(([, destination]) => destination === '00000000')?.[2]
// Written in hex, with the last part of the address first.
const address = gateway && [...Buffer.from(gateway, 'hex')].reverse().join('.')

const { lookup } = dns
dns.lookup = async (name, options) => (address && name.endsWith('.test') ? { address, family: 4 } : lookup(name, options))
syncBuiltinESMExports()
