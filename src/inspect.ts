import * as http from 'http'
import * as https from 'https'
import { classifyError } from './reachability'
import { readAddress, splitAddress } from './shared/address'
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

/**
 * Fetch a page and follow its redirects on the same host. An app must not be
 * able to send this server anywhere else.
 */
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
      next.hostname !== start.hostname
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

// The patterns for pages stop at the next `<`. Otherwise a page made of nothing
// but `<title` could keep this server busy for minutes.

export function readTitle(html: string): string {
  const title = /<title[^<>]*>([^<]*)<\/title/i.exec(html)?.[1] ?? ''
  return decodeEntities(title).replace(/\s+/g, ' ').trim().slice(0, 60)
}

/** The icon a page declares, best for a tile first, else the traditional address. */
export function findIconUrl(html: string, page: URL): URL {
  const links = html.match(/<link\b[^<>]*>/gi) ?? []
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
 * True for an address on the own network, where apps make their own
 * certificates. On the internet, a certificate that cannot be verified is a
 * warning sign, so there a person has to decide.
 */
export function isOwnNetwork(host: string): boolean {
  if (!/[.:]/.test(host)) return true // `localhost`, or a name only the own network knows
  if (/\.(local|lan|home|internal|localdomain|home\.arpa)$/.test(host)) return true
  return /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(host)
}

/**
 * How much a failure says about the app when http and https fail in different
 * ways. Speaking no https says the least: perhaps nobody has asked for it.
 */
function weight(reason: FailureReason): number {
  if (reason === 'protocol') return 0
  return ['closed', 'refused', 'unknown'].includes(reason) ? 1 : 2
}

interface InspectOptions {
  timeoutMs?: number
  /** Accept a certificate that cannot be verified, wherever the app is. */
  trust?: boolean
}

export async function inspectAddress(
  text: string,
  isAllowedHost: (host: string) => boolean,
  { timeoutMs, trust = false }: InspectOptions = {},
): Promise<InspectResult> {
  let failure: { reason: FailureReason; address: string } | undefined
  let refusesHttp: FoundApp | undefined
  let speaksOnlyHttp = false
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
    const fail = (reason: FailureReason): void => {
      if (reason === 'protocol') speaksOnlyHttp = true
      if (!failure || weight(reason) > weight(failure.reason)) {
        failure = { reason, address: url.href }
      }
    }
    for (const allowSelfSigned of [false, true]) {
      try {
        const page = await fetchPage(url, {
          allowSelfSigned,
          maxBytes: MAX_PAGE_BYTES,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
        const app = describe(url, page, allowSelfSigned)
        if (page.status === 404) {
          fail('no-page')
        } else if (page.status === 400 && url.protocol === 'http:') {
          // This is how a server says that it wants https. See if it does.
          refusesHttp = app
          fail('closed')
        } else {
          return { ok: true, app }
        }
        break
      } catch (error) {
        const reason = classifyError(error)
        const mayTrust = trust || isOwnNetwork(url.hostname)
        if (reason === 'certificate' && !allowSelfSigned && mayTrust) continue
        fail(reason)
        break
      }
    }
  }
  if (refusesHttp && speaksOnlyHttp) return { ok: true, app: refusesHttp }
  return { ok: false, ...(failure ?? { reason: 'unknown' }) }
}

function describe(typed: URL, page: Page, allowSelfSigned: boolean): FoundApp {
  const html = page.contentType.includes('html') ? page.body.toString('utf-8') : ''
  // Follow a move from http to https, but keep the page a person typed: the
  // app may have sent us to a login form.
  const address = new URL(typed)
  if (page.url.protocol !== address.protocol && page.url.hostname === address.hostname) {
    address.protocol = page.url.protocol
    address.port = page.url.port
  }
  return {
    name: readTitle(html) || address.hostname,
    ...splitAddress(address.href),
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
  // A port can lead to another one, such as from http to https.
  const found = new Map<string, FoundApp>()
  for (const result of results) {
    if (!result.ok) continue
    const { port, protocol } = new URL(result.app.url)
    if (skipPorts.has(Number(port || (protocol === 'https:' ? 443 : 80)))) continue
    if (!found.has(result.app.url)) found.set(result.app.url, result.app)
  }
  return [...found.values()]
}

export interface AppIcon {
  contentType: string
  body: Buffer
}

export async function fetchIcon(url: string, allowSelfSigned: boolean): Promise<AppIcon | null> {
  try {
    const page = await fetchPage(new URL(url), { allowSelfSigned, maxBytes: MAX_PAGE_BYTES })
    const iconUrl = findIconUrl(page.body.toString('utf-8'), page.url)
    if (!/^https?:$/.test(iconUrl.protocol) || iconUrl.hostname !== page.url.hostname) return null
    const icon = await fetchPage(iconUrl, { allowSelfSigned, maxBytes: MAX_ICON_BYTES })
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
