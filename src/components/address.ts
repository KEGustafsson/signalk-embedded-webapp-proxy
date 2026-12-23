/** The part of an address that tells apps apart. `localhost` is this device, like 127.0.0.1. */
export function origin(url: string): string {
  try {
    const { hostname, port, protocol } = new URL(url)
    const host = hostname === 'localhost' ? '127.0.0.1' : hostname
    return `${host}:${port || (protocol === 'https:' ? '443' : '80')}`
  } catch {
    return url // a webapp of this Signal K server, or not an address at all
  }
}

export function isSameDevice(a: string, b: string): boolean {
  const device = (url: string): string => origin(url).replace(/:\d+$/, '')
  return device(a) === device(b)
}

/**
 * What to save for a typed address when the app does not answer, so that its
 * settings cannot be worked out. Null for something that is not an address.
 */
export function uncheckedUrl(typed: string): string | null {
  const address = typed.trim().replace(/^:?(?=\d+(\/|$))/, '127.0.0.1:')
  if (address.startsWith('/')) return address
  const url = address.includes('://') ? address : `http://${address}`
  try {
    return new URL(url).hostname ? url : null
  } catch {
    return null
  }
}
