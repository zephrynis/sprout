/**
 * Loaded before the gateway in the tests, so that every name under `.test` leads to the stand-in code
 * host. Its real name is still looked up in the cluster.
 */
import dns from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'

const { lookup } = dns
dns.lookup = (name, options) => lookup(name.endsWith('.test') ? process.env.CODE_HOST : name, options)
syncBuiltinESMExports()
