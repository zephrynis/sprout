import { BlockList, isIPv4 } from 'node:net'

/** Every IPv4 range that is not the public internet, and what clouds put on public addresses. IPv6 is not used at all. */
const notPublic = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  // Azure's own service for each machine. It looks public and is not.
  '168.63.129.16',
]

/** Says whether an address is in one of these ranges, written as `10.0.0.0/8` or as a single address. */
export function rangesOf(ranges: string[]) {
  const list = new BlockList()
  for (const range of ranges) {
    const [address, bits = '32', ...rest] = range.split('/')
    if (!isIPv4(address) || !/^\d{1,2}$/.test(bits) || Number(bits) > 32 || rest.length > 0) {
      throw new Error(`${range} is not an IPv4 address or range.`)
    }
    list.addSubnet(address, Number(bits), 'ipv4')
  }
  return (address: string) => list.check(address)
}

export const isNotPublic = rangesOf(notPublic)
