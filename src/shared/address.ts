/** What a person types as an address, read the same way by the server and the panel. */

// Ports that by convention speak https, so that is tried first.
const HTTPS_PORTS = new Set(['443', '8443', '9443'])

/**
 * Read what a person typed as an address: `192.168.1.5:3000`, `nas.local`,
 * `:1880` and full addresses all work, also with slips such as `http:/nas`.
 * Returns the addresses to try, in order.
 */
export function readAddress(text: string): string[] {
  const typed = text.trim()
  const full = /^(https?)(?::[\\/]+|[\\/]{2,})(.*)$/i.exec(typed)
  if (full) {
    const scheme = full[1]!.toLowerCase()
    // The other scheme comes second: people mix them up, and it costs nothing.
    return [scheme, scheme === 'https' ? 'http' : 'https'].map((s) => `${s}://${full[2]!}`)
  }
  if (typed.includes('://')) return [typed]
  const local = /^:?(\d{1,5})([/?#].*)?$/.exec(typed)
  const address = local ? `127.0.0.1:${local[1]!}${local[2] ?? ''}` : typed
  const port = /^[^/?#]*:(\d+)(?:[/?#]|$)/.exec(address)?.[1] ?? ''
  const schemes = HTTPS_PORTS.has(port) ? ['https', 'http'] : ['http', 'https']
  return schemes.map((scheme) => `${scheme}://${address}`)
}

/**
 * An address the way it is saved: the app, and the page of it to open first.
 * An app often needs files from outside the page's own path, so the whole app
 * is made available, not only what is below that page.
 */
export function splitAddress(address: string): { url: string; startPage?: string } {
  const { origin, pathname, search, hash } = new URL(address)
  const startPage = `${pathname}${search}${hash}`.replace(/^\/+/, '')
  return { url: `${origin}/`, ...(startPage ? { startPage } : {}) }
}
