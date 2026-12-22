import * as http from 'http'
import * as https from 'https'
import { classifyError } from './reachability'
import type { FailureReason } from './shared/failure'
import type { FoundApp, InspectResult } from './shared/setup'

/**
 * Looks at an app the way a browser would, to work out its settings: whether
 * it needs https, whether its certificate can be verified, and what it is
 * called. That leaves the address as the only thing a person has to know.
 */

const REQUEST_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 5
const MAX_PAGE_BYTES = 512 * 1024
const MAX_ICON_BYTES = 256 * 1024

// Ports that by convention speak https, so that is tried first.
const HTTPS_PORTS = new Set(['443', '8443', '9443'])

/** Where apps that are common on boats listen by default. */
const COMMON_PORTS = [
  80, 443, 1880, 1984, 3000, 3001, 5000, 5001, 8000, 8080, 8081, 8086, 8088, 8123, 8443, 8888, 9000,
  9090, 9443, 19999,
]

export interface Page {
  url: URL
  status: number
  contentType: string
  body: Buffer
}

interface FetchOptions {
  allowSelfSigned: boolean
  maxBytes: number
  /** Decides whether a redirect to this host may be followed. */
  isAllowedHost: (host: string) => boolean
  timeoutMs?: number
}

function requestOnce(url: URL, options: FetchOptions): Promise<Page & { location?: string }> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:'
    const request = (secure ? https : http).get(
      url,
      {
        agent: false,
        headers: { accept: 'text/html,image/*,*/*', 'accept-encoding': 'identity' },
        signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
        ...(secure ? { rejectUnauthorized: !options.allowSelfSigned } : {}),
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        const finish = (): void =>
          resolve({
            url,
            status: response.statusCode ?? 0,
            contentType: String(response.headers['content-type'] ?? '').toLowerCase(),
            body: Buffer.concat(chunks).subarray(0, options.maxBytes + 1),
            ...(response.headers.location ? { location: response.headers.location } : {}),
          })
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          size += chunk.length
          if (size <= options.maxBytes) return
          finish()
          response.destroy()
        })
        response.on('end', finish)
        response.on('error', reject)
      },
    )
    request.on('error', reject)
  })
}

/** Fetch a page and follow its redirects, but never to a host that is not allowed. */
export async function fetchPage(start: URL, options: FetchOptions): Promise<Page> {
  let url = start
  for (let hop = 0; ; hop++) {
    const page = await requestOnce(url, options)
    if (page.location === undefined || page.status < 300 || page.status > 399) return page
    const next = URL.canParse(page.location, url) ? new URL(page.location, url) : null
    if (
      !next ||
      hop >= MAX_REDIRECTS ||
      !/^https?:$/.test(next.protocol) ||
      !options.isAllowedHost(next.hostname)
    ) {
      return page
    }
    url = next
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,6})|([a-z]+));/gi, (all, code?: string, name?: string) => {
    if (code) return Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : all
    return ENTITIES[(name ?? '').toLowerCase()] ?? all
  })
}

export function readTitle(html: string): string {
  const title = /<title[^>]*>([^<]*)<\/title/i.exec(html)?.[1] ?? ''
  return decodeEntities(title).replace(/\s+/g, ' ').trim().slice(0, 60)
}

/** The icon a page declares, best for a tile first, else the traditional address. */
export function findIconUrl(html: string, page: URL): URL {
  const links = html.match(/<link\b[^>]*>/gi) ?? []
  const attribute = (tag: string, name: string): string => {
    const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
    return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '')
  }
  const icons = links
    .map((tag) => ({ rel: attribute(tag, 'rel').toLowerCase(), href: attribute(tag, 'href') }))
    .filter(({ rel, href }) => /(^|\s)(apple-touch-icon|icon)(\s|$)/.test(rel) && href)
  const best = icons.find(({ rel }) => rel.includes('apple-touch-icon')) ?? icons.at(-1)
  return best && URL.canParse(best.href, page)
    ? new URL(best.href, page)
    : new URL('/favicon.ico', page)
}

/**
 * Read what a person typed as an address: `192.168.1.5:3000`, `nas.local`,
 * `:1880` and full addresses all work. Returns the addresses to try, in order.
 */
export function readAddress(text: string): string[] {
  const typed = text.trim()
  const full = /^(https?):\/\/(.*)$/i.exec(typed)
  // The other scheme comes second: people mix them up, and it costs nothing.
  if (full) return [typed, `${full[1]!.toLowerCase() === 'https' ? 'http' : 'https'}://${full[2]!}`]
  if (typed.includes('://')) return [typed]
  const local = /^:?(\d{1,5})(\/.*)?$/.exec(typed)
  const address = local ? `127.0.0.1:${local[1]!}${local[2] ?? ''}` : typed
  const port = /^[^/]*:(\d+)(?:\/|$)/.exec(address)?.[1] ?? ''
  const schemes = HTTPS_PORTS.has(port) ? ['https', 'http'] : ['http', 'https']
  return schemes.map((scheme) => `${scheme}://${address}`)
}

/**
 * True for an address on the own network, where apps make their own
 * certificates. On the internet, a certificate that cannot be verified is a
 * warning sign, so there a person has to decide.
 */
export function isOwnNetwork(host: string): boolean {
  if (!host.includes('.')) return true // `localhost`, or a name only the own network knows
  if (/\.(local|lan|home|internal|localdomain|home\.arpa)$/.test(host)) return true
  return /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(host)
}

// More useful to report than the failure of the other scheme.
const WEAK_REASONS = new Set<FailureReason>(['protocol', 'closed', 'refused', 'unknown'])

export async function inspectAddress(
  text: string,
  isAllowedHost: (host: string) => boolean,
  timeoutMs?: number,
): Promise<InspectResult> {
  let failure: FailureReason | undefined
  for (const address of readAddress(text)) {
    const url = URL.canParse(address) ? new URL(address) : null
    if (
      !url ||
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      !isAllowedHost(url.hostname)
    ) {
      return { ok: false, reason: 'invalid' }
    }
    for (const allowSelfSigned of [false, true]) {
      try {
        const page = await fetchPage(url, {
          allowSelfSigned,
          maxBytes: MAX_PAGE_BYTES,
          isAllowedHost,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
        if (page.status === 404) {
          failure = 'no-page'
          break
        }
        // A server that wants https says so with "400 Bad Request".
        if (page.status === 400 && url.protocol === 'http:') {
          failure ??= 'closed'
          break
        }
        return { ok: true, app: describe(url, page, allowSelfSigned) }
      } catch (error) {
        const reason = classifyError(error)
        if (reason === 'certificate' && !allowSelfSigned && isOwnNetwork(url.hostname)) continue
        if (failure === undefined || WEAK_REASONS.has(failure)) failure = reason
        break
      }
    }
  }
  return { ok: false, reason: failure ?? 'unknown' }
}

function describe(typed: URL, page: Page, allowSelfSigned: boolean): FoundApp {
  const html = page.contentType.includes('html') ? page.body.toString('utf-8') : ''
  // Follow a move from http to https, but keep the path a person typed: the
  // page may have sent us to a login form.
  const url = new URL(typed)
  if (page.url.protocol !== url.protocol && page.url.hostname === url.hostname) {
    url.protocol = page.url.protocol
    url.port = page.url.port
  }
  return {
    name: readTitle(html) || url.hostname,
    url: url.href,
    allowSelfSigned,
    // An app that already knows its address behind this plugin must be left alone.
    rewritePaths: !html.includes('/plugins/signalk-embedded-webapp-proxy/proxy/'),
  }
}

/** Look for apps on this device. */
export async function findApps(
  skipPorts: Set<number>,
  inspect: (address: string) => Promise<InspectResult>,
): Promise<FoundApp[]> {
  const results = await Promise.all(
    COMMON_PORTS.filter((port) => !skipPorts.has(port)).map((port) => inspect(`127.0.0.1:${port}`)),
  )
  return results.flatMap((result) => (result.ok ? [result.app] : []))
}

export interface AppIcon {
  contentType: string
  body: Buffer
}

export async function fetchIcon(
  url: string,
  allowSelfSigned: boolean,
  isAllowedHost: (host: string) => boolean,
): Promise<AppIcon | null> {
  try {
    const options = { allowSelfSigned, isAllowedHost }
    const page = await fetchPage(new URL(url), { ...options, maxBytes: MAX_PAGE_BYTES })
    const iconUrl = findIconUrl(page.body.toString('utf-8'), page.url)
    if (!/^https?:$/.test(iconUrl.protocol) || !isAllowedHost(iconUrl.hostname)) return null
    const icon = await fetchPage(iconUrl, { ...options, maxBytes: MAX_ICON_BYTES })
    const usable =
      icon.status === 200 &&
      icon.contentType.startsWith('image/') &&
      icon.body.length > 0 &&
      icon.body.length <= MAX_ICON_BYTES
    return usable ? { contentType: icon.contentType, body: icon.body } : null
  } catch {
    return null // The app is not running. Its tile shows a letter instead.
  }
}
