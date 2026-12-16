/** What a User-Agent string says about a device, in words a person would use. */
export interface Device {
  /** e.g. "Chrome on Windows", or "Unknown device". */
  name: string
  kind: 'desktop' | 'mobile'
}

// Order matters: Edge and Opera also say "Chrome", and Chrome also says "Safari".
const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
]

// Order matters here too: Android says "Linux", and iPhones say "like Mac OS X".
const SYSTEMS: [RegExp, string, Device['kind']][] = [
  [/iPhone|iPod/, 'iPhone', 'mobile'],
  [/iPad/, 'iPad', 'mobile'],
  [/Android/, 'Android', 'mobile'],
  [/Windows/, 'Windows', 'desktop'],
  [/Mac OS X|Macintosh/, 'macOS', 'desktop'],
  [/CrOS/, 'ChromeOS', 'desktop'],
  [/Linux|X11/, 'Linux', 'desktop'],
]

/** Reads the browser and operating system out of a User-Agent string, as far as it can. */
export function describeDevice(userAgent: string | null): Device {
  if (!userAgent) return { name: 'Unknown device', kind: 'desktop' }
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1]
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))
  if (browser && system) return { name: `${browser} on ${system[1]}`, kind: system[2] }
  if (browser) return { name: browser, kind: 'desktop' }
  if (system) return { name: system[1], kind: system[2] }
  // Not a browser: a script or tool, which names itself first, e.g. "curl/8.5.0".
  const product = /^([\w.-]+)/.exec(userAgent)?.[1]
  return { name: product ?? 'Unknown device', kind: 'desktop' }
}
