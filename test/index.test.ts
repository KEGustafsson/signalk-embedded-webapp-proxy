import { createHash } from 'crypto'
import type { Plugin, ServerAPI } from '@signalk/server-api'
import type { IRouter, Request, Response } from 'express'
import http, { type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo, Socket } from 'net'
import { EventEmitter } from 'events'

type MiddlewareFn = (req: Request, res: Response, next: () => void) => void

interface MockProxyMiddleware {
  (...args: Parameters<MiddlewareFn>): void
  upgrade?: jest.Mock
}

const mockCreateProxyMiddleware = jest.fn<MockProxyMiddleware, [options: Record<string, unknown>]>()

jest.mock('http-proxy-middleware', () => ({
  createProxyMiddleware: (options: Record<string, unknown>) => mockCreateProxyMiddleware(options),
  fixRequestBody: jest.fn(),
}))

interface ServerAPIWithServer extends ServerAPI {
  server?: Server
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pluginFactory = require('../src/index') as (app: ServerAPIWithServer) => Plugin

// Pure helpers attached to the factory for direct unit testing (see the
// Object.assign at the bottom of src/index.ts).
const H = pluginFactory as unknown as {
  computeProxiedSuffix(url: string, base: string): string
  resolveAppIndex(appId: string, apps: unknown[]): number
  addCspNonce(csp: string, nonce: string): string
  rewriteSetCookie(values: string[], prefix: string, base: string): string[]
  rewriteHtmlAttributes(html: string, prefix: string, base: string): string
  rewriteEmbeddedBasePath(html: string, prefix: string, base: string): string
  isRootNamespace(path: string): boolean
  isValidHost(host: string): boolean
  normalizeHost(host: string): string
  splitCookieAttributes(cookie: string): string[]
  resolveRootEscape(
    path: string,
    pair: { main: unknown; root?: unknown },
  ): { path: string; proxy: unknown }
  jsLiteral(s: string): string
}

const mockError = jest.fn()
// A real SignalK server always exposes its HTTP server; the shared mock mirrors that
// (recreated each test in beforeEach so upgrade listeners don't accumulate).
// The dedicated "no server" scenario builds its own app inline.
let mockApp: ServerAPIWithServer

/** Minimal valid config with one app entry */
function oneApp(overrides: Record<string, unknown> = {}): object {
  return { apps: [{ name: 'Test App', url: 'http://localhost:9000', ...overrides }] }
}

interface Place {
  host?: string
  place?: string
  route?: string
}
const rootOf = ({ place = 'grafana', route = 'proxy' }: Place): string =>
  `/plugins/signalk-embedded-webapp-proxy/${route}/${place}`
const hashOf = (at: Place): string =>
  createHash('sha256')
    .update(`${at.host ?? ''}${rootOf(at)}`)
    .digest('hex')

/** What an error page asks about its app, for a request to the route of that. */
const checkOf = (
  app: string,
  { again = false, ...at }: Place & { again?: boolean } = {},
): { url: string; originalUrl: string } => {
  const key = hashOf(at).slice(0, 12)
  const url = `/__ewp-check__?at=${key}&app=${app}${again ? '&again' : ''}&time=1`
  return { url, originalUrl: rootOf(at) + url }
}
/** The answer when the app is there. The proof is for this place only, and is in the page, too. */
const readyOf = (at: Place = {}): string => `{"ready":true,"proof":"${hashOf(at).slice(12, 24)}"}`

/** The list of apps without the generated ids, which most tests are not about. */
function listedApps(res: Response): unknown {
  const list = (res.json as jest.Mock).mock.calls[0][0] as Record<string, unknown>[]
  return list.map(({ id: _id, addressId: _addressId, ...app }) => app)
}

type ProxyReqFn = (proxyReq: { setHeader: jest.Mock; once: jest.Mock }, req: unknown) => void

/** A response that records what the plugin answers itself. */
function mockErrorResponse(): Response {
  return { writeHead: jest.fn(), end: jest.fn() } as unknown as Response
}

function errorBody(res: { end: unknown }): Record<string, unknown> {
  return JSON.parse((res.end as jest.Mock).mock.calls[0][0] as string) as Record<string, unknown>
}

/** Extracts the proxyReq handler from the *main* (first) createProxyMiddleware call.
 * When an app has a path-scoped target plus rewritePaths, the plugin creates a second
 * host-only proxy (call index 1) — tests that probe rewrite behavior want the first. */
function extractProxyReqHandler(): ProxyReqFn {
  const options = (mockCreateProxyMiddleware.mock.calls[0] as [Record<string, unknown>])[0]
  return (options['on'] as Record<string, unknown>)['proxyReq'] as ProxyReqFn
}

/** Extracts the proxyReqWs (WebSocket upgrade) handler from the first createProxyMiddleware call. */
function extractProxyReqWsHandler(): ProxyReqFn {
  const options = (mockCreateProxyMiddleware.mock.calls[0] as [Record<string, unknown>])[0]
  return (options['on'] as Record<string, unknown>)['proxyReqWs'] as ProxyReqFn
}

describe('signalk-embedded-webapp-proxy plugin', () => {
  let plugin: Plugin

  beforeEach(() => {
    jest.clearAllMocks()
    mockApp = {
      error: mockError,
      server: new EventEmitter() as unknown as Server,
    } as unknown as ServerAPIWithServer
    plugin = pluginFactory(mockApp)
  })

  describe('metadata', () => {
    it('has the correct plugin id', () => {
      expect(plugin.id).toBe('signalk-embedded-webapp-proxy')
    })

    it('has the correct plugin name', () => {
      expect(plugin.name).toBe('Embedded Webapp Proxy')
    })

    it('has a description', () => {
      expect(plugin.description).toBeDefined()
      expect(typeof plugin.description).toBe('string')
      expect(plugin.description!.length).toBeGreaterThan(0)
    })
  })

  describe('schema', () => {
    it('returns a valid JSON Schema object', () => {
      const schema = typeof plugin.schema === 'function' ? plugin.schema() : plugin.schema
      expect(schema).toHaveProperty('type', 'object')
      expect(schema).toHaveProperty('properties')
    })

    it('defines an apps array property', () => {
      const schema = typeof plugin.schema === 'function' ? plugin.schema() : plugin.schema
      const properties = (schema as Record<string, unknown>)['properties'] as Record<
        string,
        Record<string, unknown>
      >
      expect(properties['apps']).toBeDefined()
      expect(properties['apps']!['type']).toBe('array')
    })

    it('apps items define name, appPath, url, allowSelfSigned, rewritePaths, and timeout', () => {
      const schema = typeof plugin.schema === 'function' ? plugin.schema() : plugin.schema
      const properties = (schema as Record<string, unknown>)['properties'] as Record<
        string,
        Record<string, unknown>
      >
      const items = properties['apps']!['items'] as Record<string, unknown>
      const itemProps = items['properties'] as Record<string, Record<string, unknown>>
      expect(itemProps['name']!['type']).toBe('string')
      expect(itemProps['appPath']!['type']).toBe('string')
      expect(itemProps['url']!['type']).toBe('string')
      expect(itemProps['allowSelfSigned']!['type']).toBe('boolean')
      expect(itemProps['allowSelfSigned']!['default']).toBe(false)
      expect(itemProps['rewritePaths']!['type']).toBe('boolean')
      expect(itemProps['rewritePaths']!['default']).toBe(false)
      expect(itemProps['timeout']!['type']).toBe('number')
      expect(itemProps['timeout']!['default']).toBe(0)
    })
  })

  describe('start/stop lifecycle', () => {
    const dummyProxy: MockProxyMiddleware = jest.fn()

    beforeEach(() => {
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)
    })

    it('creates proxy middleware with correct target on start', () => {
      plugin.start(oneApp(), jest.fn())

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(1)
      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://localhost:9000')
      expect(options['changeOrigin']).toBe(true)
      expect(options['ws']).toBe(false)
    })

    it('creates one proxy per configured app', () => {
      plugin.start(
        {
          apps: [
            { name: 'App A', url: 'http://localhost:9000' },
            { name: 'App B', url: 'http://192.168.1.1:3000' },
          ],
        },
        jest.fn(),
      )

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(2)
      const targets = (mockCreateProxyMiddleware.mock.calls as unknown[][]).map(
        (c) => (c[0] as Record<string, unknown>)['target'],
      )
      expect(targets).toContain('http://localhost:9000')
      expect(targets).toContain('http://192.168.1.1:3000')
    })

    it('uses custom host and port from URL', () => {
      plugin.start(oneApp({ url: 'http://192.168.1.100:9443' }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://192.168.1.100:9443')
    })

    it('includes base path from URL in target', () => {
      plugin.start(oneApp({ url: 'http://localhost:9000/admin' }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://localhost:9000/admin')
    })

    it('creates no proxies when apps array is empty', () => {
      plugin.start({ apps: [] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('reports no apps configured when started with empty apps', () => {
      plugin.start({ apps: [] }, jest.fn())

      expect(plugin.statusMessage?.()).toBe('No apps configured')
    })

    it('skips app when url field is absent', () => {
      plugin.start({ apps: [{ name: 'X' }] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('index 0'))
    })

    it('skips app when url is an empty string', () => {
      plugin.start({ apps: [{ name: 'X', url: '' }] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when url is not parseable', () => {
      plugin.start({ apps: [{ name: 'X', url: 'not a url' }] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('infers port 80 when http URL omits the port', () => {
      plugin.start({ apps: [{ name: 'X', url: 'http://localhost' }] }, jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://localhost:80')
    })

    it('infers port 443 when https URL omits the port', () => {
      plugin.start({ apps: [{ name: 'X', url: 'https://myapp.local' }] }, jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('https://myapp.local:443')
    })

    it('creates no proxies when apps key is missing', () => {
      plugin.start({}, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when URL scheme is not http or https', () => {
      plugin.start({ apps: [{ name: 'X', url: 'ftp://localhost:9000' }] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when URL contains embedded credentials', () => {
      plugin.start({ apps: [{ name: 'X', url: 'http://user:pass@evil.com:9000' }] }, jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when host is an IPv6 address and reports a clear error', () => {
      plugin.start(oneApp({ url: 'http://[::1]:9000' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('IPv6'))
    })

    it('skips app when host is a cloud metadata IP', () => {
      plugin.start(oneApp({ url: 'http://169.254.169.254:9000' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when host is cloud metadata with trailing dot', () => {
      plugin.start(oneApp({ url: 'http://169.254.169.254.:9000' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('skips app when host is cloud metadata with mixed case', () => {
      plugin.start(oneApp({ url: 'http://Metadata.Google.Internal:9000' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('normalizes host to lowercase', () => {
      plugin.start(oneApp({ url: 'http://MyHost.Local:9000' }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://myhost.local:9000')
    })

    it('strips trailing dot from host', () => {
      plugin.start(oneApp({ url: 'http://myhost.local.:9000' }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://myhost.local:9000')
    })

    it('caps apps at MAX_APP_SLOTS and ignores entries beyond the limit', () => {
      const manyApps = Array.from({ length: 20 }, (_, i) => ({
        name: `App ${i}`,
        url: `http://localhost:${9000 + i}`,
      }))
      plugin.start({ apps: manyApps }, jest.fn())

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(16)
    })

    it('logs an error for each app dropped past MAX_APP_SLOTS', () => {
      // Silent truncation is a footgun — an operator who configures the 17th
      // app must get a signal in the log instead of wondering why it's not
      // reachable.
      const manyApps = Array.from({ length: 18 }, (_, i) => ({
        name: `App ${i}`,
        url: `http://localhost:${9000 + i}`,
      }))
      plugin.start({ apps: manyApps }, jest.fn())

      const dropMessages = mockError.mock.calls
        .map((c) => (c[0] as string) ?? '')
        .filter((m) => m.includes('MAX_APP_SLOTS'))
      expect(dropMessages).toHaveLength(2) // apps at index 16 and 17
      expect(dropMessages[0]).toContain('index 16')
      expect(dropMessages[1]).toContain('index 17')
    })

    it('uses https scheme when URL uses https', () => {
      plugin.start(oneApp({ url: 'https://localhost:9443' }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('https://localhost:9443')
      expect(options['secure']).toBe(true)
    })

    it('sets secure to false when allowSelfSigned is true with https', () => {
      plugin.start(oneApp({ url: 'https://localhost:9443', allowSelfSigned: true }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('https://localhost:9443')
      expect(options['secure']).toBe(false)
    })

    it('configures a proxyReq handler that sets forwarding headers', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()
      expect(proxyReqHandler).toBeDefined()
      expect(typeof proxyReqHandler).toBe('function')

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.1', encrypted: false },
        headers: {},
      }

      proxyReqHandler(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Real-IP']).toBe('10.0.0.1')
      expect(headerMap['X-Forwarded-For']).toBe('10.0.0.1')
      expect(headerMap['X-Forwarded-Proto']).toBe('http')
    })

    it('constrains upstream Accept-Encoding to client-accepted encodings we can decompress', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.1' },
        headers: { 'accept-encoding': 'gzip, deflate, br, zstd' },
      })
      const calls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const ae = Object.fromEntries(calls.map(([k, v]) => [k, v]))['Accept-Encoding']
      expect(ae).toBe('gzip, deflate, br')
    })

    it('falls back to identity when client Accept-Encoding has nothing we can decompress', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.1' },
        headers: { 'accept-encoding': 'zstd' },
      })
      const calls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const ae = Object.fromEntries(calls.map(([k, v]) => [k, v]))['Accept-Encoding']
      expect(ae).toBe('identity')
    })

    it('does not override Accept-Encoding when rewritePaths is disabled', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp(), jest.fn())
      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.1' },
        headers: { 'accept-encoding': 'gzip, deflate, br, zstd' },
      })
      const calls = mockProxyReq.setHeader.mock.calls as [string, string][]
      expect(calls.find(([k]) => k === 'Accept-Encoding')).toBeUndefined()
    })

    it('overwrites a client-supplied X-Forwarded-For with the observed remote address', () => {
      // SECURITY: appending to the client-supplied chain would let the caller
      // spoof the "real" IP that upstream apps trust from the leftmost entry.
      // The proxy only emits what it has actually observed.
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.2', encrypted: true },
        headers: { 'x-forwarded-for': '192.168.1.1, evil' },
      }

      proxyReqHandler(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-For']).toBe('10.0.0.2')
      expect(headerMap['X-Forwarded-Proto']).toBe('https')
    })

    it('rejects garbage X-Forwarded-Proto values and falls back to default proto', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp(), jest.fn())
      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.3', encrypted: true },
        headers: { 'x-forwarded-proto': 'javascript:alert(1)' },
      })
      const headerMap = Object.fromEntries(
        (mockProxyReq.setHeader.mock.calls as [string, string][]).map(([k, v]) => [k, v]),
      )
      expect(headerMap['X-Forwarded-Proto']).toBe('https')
    })

    it('passes through upstream x-forwarded-proto when present', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.3', encrypted: false },
        headers: { 'x-forwarded-proto': 'https' },
      }

      proxyReqHandler(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-Proto']).toBe('https')
    })

    it('takes the first value when x-forwarded-proto is comma-separated', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.4', encrypted: false },
        headers: { 'x-forwarded-proto': 'https, http' },
      }

      proxyReqHandler(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-Proto']).toBe('https')
    })

    it('rewrites Origin header on HTTP proxyReq to the target origin', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp({ url: 'https://127.0.0.1:9443' }), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.5', encrypted: true },
        headers: { origin: 'https://signalk.local:3443', host: 'signalk.local:3443' },
      }

      proxyReqHandler(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['Origin']).toBe('https://127.0.0.1:9443')
      // The original host must still be recoverable via X-Forwarded-Host.
      expect(headerMap['X-Forwarded-Host']).toBe('signalk.local:3443')
    })

    it('omits port in target Origin when target uses default scheme port', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp({ url: 'https://upstream.example.com' }), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.6', encrypted: true },
        headers: { origin: 'https://signalk.local:3443', host: 'signalk.local:3443' },
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      // Port 443 is the default for https — must be omitted so Origin matches
      // the Host header that changeOrigin: true writes (no default-port suffix).
      expect(headerMap['Origin']).toBe('https://upstream.example.com')
    })

    it('does not set Origin on HTTP proxyReq when request has no Origin header', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp({ url: 'https://127.0.0.1:9443' }), jest.fn())

      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.7', encrypted: true },
        headers: {},
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      expect(setCalls.find(([k]) => k === 'Origin')).toBeUndefined()
    })

    it('ignores allowSelfSigned when scheme is http', () => {
      plugin.start(oneApp({ allowSelfSigned: true }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['target']).toBe('http://localhost:9000')
      expect(options['secure']).toBe(true)
    })

    it('cleans up on stop', () => {
      plugin.start(oneApp(), jest.fn())
      void plugin.stop()

      expect(plugin.statusMessage?.()).toBe('Not started')
    })

    it('passes proxyTimeout to middleware when timeout is configured', () => {
      plugin.start(oneApp({ timeout: 30000 }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['proxyTimeout']).toBe(30000)
    })

    it('does not set proxyTimeout when timeout is 0', () => {
      plugin.start(oneApp({ timeout: 0 }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['proxyTimeout']).toBeUndefined()
    })

    it('skips app when timeout is negative', () => {
      plugin.start(oneApp({ timeout: -100 }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('timeout'))
    })

    it('skips app when timeout is Infinity (e.g. 1e309 in JSON)', () => {
      plugin.start(oneApp({ timeout: Infinity }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('timeout'))
    })

    it('skips app when timeout is NaN', () => {
      plugin.start(oneApp({ timeout: NaN }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('timeout'))
    })

    it('floors fractional timeout values', () => {
      plugin.start(oneApp({ timeout: 5500.9 }), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['proxyTimeout']).toBe(5500)
    })

    it('accepts a valid appPath', () => {
      plugin.start(oneApp({ appPath: 'portainer' }), jest.fn())

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(1)
    })

    it('accepts appPath with letters, digits, and hyphens', () => {
      plugin.start(oneApp({ appPath: 'my-app-2' }), jest.fn())

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(1)
    })

    it('skips app when appPath starts with a digit', () => {
      plugin.start(oneApp({ appPath: '0abc' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('appPath'))
    })

    it('skips app when appPath contains invalid characters', () => {
      plugin.start(oneApp({ appPath: 'my_app' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('appPath'))
    })

    it('skips app when appPath contains slashes', () => {
      plugin.start(oneApp({ appPath: 'my/app' }), jest.fn())

      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('appPath'))
    })

    it('skips second app when appPath is duplicated', () => {
      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://localhost:9000', appPath: 'portainer' },
            { name: 'B', url: 'http://localhost:3000', appPath: 'portainer' },
          ],
        },
        jest.fn(),
      )

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(1)
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('Duplicate appPath'))
    })

    it('detects duplicate appPath case-insensitively', () => {
      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://localhost:9000', appPath: 'Portainer' },
            { name: 'B', url: 'http://localhost:3000', appPath: 'portainer' },
          ],
        },
        jest.fn(),
      )

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(1)
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('Duplicate appPath'))
    })

    it('treats empty appPath as no custom path (no conflict)', () => {
      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://localhost:9000' },
            { name: 'B', url: 'http://localhost:3000' },
          ],
        },
        jest.fn(),
      )

      expect(mockCreateProxyMiddleware).toHaveBeenCalledTimes(2)
    })

    it('skips app when appPath exceeds 64 characters', () => {
      plugin.start(oneApp({ appPath: 'a'.repeat(65) }), jest.fn())
      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('exceeds 64 characters'))
    })

    it('always enables selfHandleResponse and proxyRes handler', () => {
      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['selfHandleResponse']).toBe(true)
      const on = options['on'] as Record<string, unknown>
      expect(on['proxyRes']).toBeDefined()
      expect(typeof on['proxyRes']).toBe('function')
    })

    it('uses appPath in rewrite prefix when both appPath and rewritePaths are set', () => {
      plugin.start(
        {
          apps: [
            { name: 'P', url: 'http://localhost:9000', appPath: 'portainer', rewritePaths: true },
          ],
        },
        jest.fn(),
      )

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['selfHandleResponse']).toBe(true)
    })

    it('defaults rewritePaths to false when not specified', () => {
      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      expect(options['selfHandleResponse']).toBe(true)
    })
  })

  describe('statusMessage', () => {
    beforeEach(() => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
    })

    it('returns not started before start is called', () => {
      expect(plugin.statusMessage?.()).toBe('Not started')
    })

    it('returns target info after start with one app', () => {
      plugin.start(oneApp({ url: 'http://myhost:8080' }), jest.fn())
      expect(plugin.statusMessage?.()).toBe('Proxying to: http://myhost:8080')
    })

    it('returns target info including base path when url has a path', () => {
      plugin.start(oneApp({ url: 'http://myhost:8080/admin' }), jest.fn())
      expect(plugin.statusMessage?.()).toBe('Proxying to: http://myhost:8080/admin')
    })

    it('returns all targets after start with multiple apps', () => {
      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://host-a:8080' },
            { name: 'B', url: 'http://host-b:3000' },
          ],
        },
        jest.fn(),
      )
      expect(plugin.statusMessage?.()).toBe('Proxying to: http://host-a:8080, http://host-b:3000')
    })

    it('returns not started after stop', () => {
      plugin.start(oneApp(), jest.fn())
      void plugin.stop()
      expect(plugin.statusMessage?.()).toBe('Not started')
    })
  })

  describe('registerWithRouter', () => {
    let mockRouter: IRouter
    let registeredHandlers: Map<string, MiddlewareFn>
    let registeredGetHandlers: Map<string, (req: Request, res: Response) => void>

    beforeEach(() => {
      registeredHandlers = new Map()
      registeredGetHandlers = new Map()
      mockRouter = {
        use: jest.fn((path: string, handler: MiddlewareFn) => {
          registeredHandlers.set(path, handler)
          return mockRouter
        }),
        get: jest.fn((path: string, handler: (req: Request, res: Response) => void) => {
          registeredGetHandlers.set(path, handler)
          return mockRouter
        }),
      } as unknown as IRouter
    })

    it('registers /apps GET route', () => {
      plugin.registerWithRouter!(mockRouter)
      expect(mockRouter.get).toHaveBeenCalledWith('/apps', expect.any(Function))
    })

    it('/status reports each app that is set up, and says so once stopped', async () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      const { createServer } = jest.requireActual<typeof import('http')>('http')
      // Strict about the slash at the end, like the address the panel opens.
      const upstream = createServer((req, res) => {
        res.statusCode = req.url === '/app/' ? 200 : 404
        res.end()
      })
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
      const { port } = upstream.address() as { port: number }
      const readStatus = (): Promise<unknown> =>
        new Promise((resolve) =>
          registeredGetHandlers.get('/status')!(
            {} as Request,
            { setHeader: jest.fn(), json: resolve } as unknown as Response,
          ),
        )
      try {
        plugin.start(oneApp({ url: `http://127.0.0.1:${port}/app//` }), jest.fn())
        plugin.registerWithRouter!(mockRouter)
        await expect(readStatus()).resolves.toEqual([
          { index: 0, id: expect.any(String) as string, online: true },
        ])
        void plugin.stop()
        const res = mockErrorResponse()
        registeredGetHandlers.get('/status')!({} as Request, res)
        expect(errorBody(res)).toMatchObject({ reason: 'not-started' })
      } finally {
        upstream.close()
      }
    })

    it('/apps does not pretend that there are no apps while the plugin is not running', () => {
      plugin.registerWithRouter!(mockRouter)
      const res = mockErrorResponse()
      registeredGetHandlers.get('/apps')!({} as Request, res)
      expect(res.writeHead).toHaveBeenCalledWith(503, expect.anything())
      expect(errorBody(res)).toMatchObject({ reason: 'not-started' })
    })

    it('/apps returns configured app list after start', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(
        {
          apps: [
            { name: 'Portainer', url: 'http://localhost:9000', appPath: 'portainer' },
            { name: 'Grafana', url: 'http://localhost:3000' },
          ],
        },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)
      const handler = registeredGetHandlers.get('/apps')!
      const mockRes = { json: jest.fn() } as unknown as Response
      handler({} as Request, mockRes)
      expect(listedApps(mockRes)).toEqual([
        { index: 0, name: 'Portainer', appPath: 'portainer' },
        { index: 1, name: 'Grafana' },
      ])
    })

    it('keeps surviving apps at their original index when a middle app fails validation', () => {
      // Regression for silent re-indexing: a bad app at index 1 must not shift
      // the app configured at index 2 down to /proxy/1.
      const proxy0: MockProxyMiddleware = jest.fn()
      const proxy2: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(proxy0).mockReturnValueOnce(proxy2)

      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://host-a:8080' },
            { name: 'Bad', url: 'not a url' },
            { name: 'C', url: 'http://host-c:3000' },
          ],
        },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      // /apps skips the failed slot but C keeps index 2.
      const appsHandler = registeredGetHandlers.get('/apps')!
      const appsRes = { json: jest.fn() } as unknown as Response
      appsHandler({} as Request, appsRes)
      expect(listedApps(appsRes)).toEqual([
        { index: 0, name: 'A' },
        { index: 2, name: 'C' },
      ])

      const handler = registeredHandlers.get('/proxy/:appId')!
      const next = jest.fn()

      // /proxy/2 still reaches C (not shifted down to index 1).
      handler({ params: { appId: '2' }, url: '/' } as unknown as Request, {} as Response, next)
      expect(proxy2).toHaveBeenCalled()
      expect(proxy0).not.toHaveBeenCalled()

      // /proxy/1 is the failed slot → 404.
      const res1 = mockErrorResponse()
      handler({ params: { appId: '1' }, url: '/' } as unknown as Request, res1, next)
      expect(res1.writeHead).toHaveBeenCalledWith(404, expect.anything())

      // The failed app was logged with its original config index.
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('config index 1'))
    })

    it('keeps indices stable when a non-object config entry sits between valid apps', () => {
      // A non-object slot (string/null/number) must become a null placeholder
      // too, not be filtered out (which would collapse later indices).
      const proxy0: MockProxyMiddleware = jest.fn()
      const proxy2: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(proxy0).mockReturnValueOnce(proxy2)

      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://host-a:8080' },
            'not-an-object',
            { name: 'C', url: 'http://host-c:3000' },
          ],
        },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      const appsHandler = registeredGetHandlers.get('/apps')!
      const appsRes = { json: jest.fn() } as unknown as Response
      appsHandler({} as Request, appsRes)
      expect(listedApps(appsRes)).toEqual([
        { index: 0, name: 'A' },
        { index: 2, name: 'C' },
      ])

      const handler = registeredHandlers.get('/proxy/:appId')!
      const next = jest.fn()
      handler({ params: { appId: '2' }, url: '/' } as unknown as Request, {} as Response, next)
      expect(proxy2).toHaveBeenCalled()

      const res1 = mockErrorResponse()
      handler({ params: { appId: '1' }, url: '/' } as unknown as Request, res1, next)
      expect(res1.writeHead).toHaveBeenCalledWith(404, expect.anything())
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('config index 1'))
    })

    it('registers parameterized /proxy/:appId route', () => {
      plugin.registerWithRouter!(mockRouter)
      expect(mockRouter.use).toHaveBeenCalledWith('/proxy/:appId', expect.any(Function))
    })

    it('strips invalid header names before invoking the proxy', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = {
        params: { appId: '0' },
        headers: {
          'content-type': 'text/html',
          'primus::req::backup': {},
          'x-custom': 'ok',
        },
      } as unknown as Request
      const mockRes = {} as Response
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(mockReq.headers).not.toHaveProperty('primus::req::backup')
      expect(mockReq.headers).toHaveProperty('content-type', 'text/html')
      expect(mockReq.headers).toHaveProperty('x-custom', 'ok')
    })

    it('returns 503 when plugin is not started', () => {
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: '0' } } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(mockRes.writeHead).toHaveBeenCalledWith(503, expect.anything())
      expect(errorBody(mockRes)).toEqual({ error: 'Plugin is not started', reason: 'not-started' })
    })

    it('delegates /proxy/0 to proxies[0] when started with one app', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: '0' } } as unknown as Request
      const mockRes = {} as Response
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(dummyProxy).toHaveBeenCalledWith(mockReq, mockRes, mockNext)
    })

    it('delegates /proxy/1 to proxies[1] when started with two apps', () => {
      const proxy0: MockProxyMiddleware = jest.fn()
      const proxy1: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(proxy0).mockReturnValueOnce(proxy1)

      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://host-a:8080' },
            { name: 'B', url: 'http://host-b:3000' },
          ],
        },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: '1' } } as unknown as Request
      const mockRes = {} as Response
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(proxy1).toHaveBeenCalledWith(mockReq, mockRes, mockNext)
      expect(proxy0).not.toHaveBeenCalled()
    })

    it('returns 404 for out-of-range numeric index', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: '1' } } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(mockRes.writeHead).toHaveBeenCalledWith(404, expect.anything())
      expect(errorBody(mockRes)).toEqual({ error: 'No app found for "1"', reason: 'unknown-app' })
    })

    it('delegates via appPath when configured', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(
        { apps: [{ name: 'P', url: 'http://localhost:9000', appPath: 'portainer' }] },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: 'portainer' } } as unknown as Request
      const mockRes = {} as Response
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(dummyProxy).toHaveBeenCalledWith(mockReq, mockRes, mockNext)
    })

    it('appPath resolution is case-insensitive', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(
        { apps: [{ name: 'P', url: 'http://localhost:9000', appPath: 'Portainer' }] },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: 'portainer' } } as unknown as Request
      const mockRes = {} as Response
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(dummyProxy).toHaveBeenCalledWith(mockReq, mockRes, mockNext)
    })

    it('returns 404 for unknown appPath', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: 'unknown' } } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(mockRes.writeHead).toHaveBeenCalledWith(404, expect.anything())
    })

    describe('a check of the error page', () => {
      let proxy: jest.Mock
      let server: http.Server
      let url: string
      let status: number

      beforeEach(async () => {
        proxy = jest.fn()
        mockCreateProxyMiddleware.mockReturnValue(proxy as unknown as MockProxyMiddleware)
        status = 200
        server = http.createServer((_, res) => void res.writeHead(status).end())
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        plugin.start(oneApp({ appPath: 'grafana', url }), jest.fn())
        plugin.registerWithRouter!(mockRouter)
      })
      afterEach(() => void server.close())

      const readId = (): string => {
        const res = { json: jest.fn() } as unknown as Response
        registeredGetHandlers.get('/apps')!({} as Request, res)
        return (res.json as jest.Mock).mock.calls[0][0][0].id as string
      }
      const check = async (
        id: string,
        meanwhile = (): void => undefined,
        again = false,
      ): Promise<Response> => {
        const req = {
          method: 'GET',
          params: { appId: 'grafana' },
          ...checkOf(id, { again }),
          headers: {},
        } as unknown as Request
        const res = mockErrorResponse()
        const answered = new Promise((resolve) =>
          (res.end as jest.Mock).mockImplementation(resolve),
        )
        registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
        meanwhile()
        await answered
        // The app itself must never get it.
        expect(proxy).not.toHaveBeenCalled()
        return res
      }

      it.each([200, 302, 404, 500])('says when the app answers (%s)', async (code) => {
        status = code
        expect((await check(readId())).end).toHaveBeenCalledWith(readyOf())
        // Also to a page that does not know the app.
        expect((await check('')).end).toHaveBeenCalledWith(readyOf())
      })

      it('says why the app cannot be reached', async () => {
        const proof = hashOf({}).slice(12, 24)
        await new Promise((resolve) => server.close(resolve))
        expect(errorBody(await check(readId()))).toMatchObject({ reason: 'refused', proof })
      })

      it('does not ask the app when the user wants to try again', async () => {
        await new Promise((resolve) => server.close(resolve))
        expect((await check(readId(), undefined, true)).end).toHaveBeenCalledWith(readyOf())
        expect((await check('other', undefined, true)).writeHead).toHaveBeenCalledWith(
          409,
          expect.anything(),
        )
      })

      it('is refused when the address leads to another app', async () => {
        const id = readId()
        plugin.start(oneApp({ appPath: 'grafana', url: 'http://localhost:9001' }), jest.fn())
        const res = await check(id)
        expect(res.writeHead).toHaveBeenCalledWith(409, expect.anything())
        expect(errorBody(res)).toMatchObject({ reason: 'changed' })
      })

      it('asks no other app', async () => {
        const asked = jest.fn((_: IncomingMessage, res: ServerResponse) => void res.end())
        const other = http.createServer(asked)
        await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
        try {
          const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
          const apps = [
            { name: 'Grafana', url, appPath: 'grafana' },
            { name: 'Other', url: otherUrl },
          ]
          plugin.start({ apps }, jest.fn())
          expect((await check(readId())).end).toHaveBeenCalledWith(readyOf())
          expect(asked).not.toHaveBeenCalled()
        } finally {
          await new Promise((resolve) => other.close(resolve))
        }
      })

      it('tells nothing about an app that was changed in the meantime', async () => {
        const res = await check(readId(), () => void plugin.stop())
        expect(errorBody(res)).toMatchObject({ reason: 'not-started' })
      })
    })

    describe('the address the panel opens', () => {
      const apps = [
        { name: 'Grafana', url: 'http://localhost:3000', appPath: 'grafana' },
        { name: 'Node-RED', url: 'http://localhost:1880' },
        { name: 'Node-RED again', url: 'http://localhost:1880' },
      ]
      let ids: string[]

      beforeEach(() => {
        plugin.start({ apps }, jest.fn())
        plugin.registerWithRouter!(mockRouter)
        const res = { json: jest.fn() } as unknown as Response
        registeredGetHandlers.get('/apps')!({} as Request, res)
        ids = ((res.json as jest.Mock).mock.calls[0][0] as { id: string }[]).map(({ id }) => id)
      })

      /** From the panel, if nothing else is said. */
      const open = (id: string, place: string, given = {}): Response => {
        const res = mockErrorResponse()
        const headers = { 'sec-fetch-site': 'same-origin', ...given }
        const req = { method: 'GET', params: { id, place }, headers } as unknown as Request
        registeredGetHandlers.get('/open/:id/:place')!(req, res)
        return res
      }
      const leadsTo = (path: string): unknown[] => [
        302,
        expect.objectContaining({
          Location: `/plugins/signalk-embedded-webapp-proxy/proxy/${path}/`,
        }),
      ]

      it('leads to the app', () => {
        expect(open(ids[0]!, 'grafana').writeHead).toHaveBeenCalledWith(...leadsTo('grafana'))
        expect(open(ids[1]!, '1').writeHead).toHaveBeenCalledWith(...leadsTo('1'))
        expect(open(ids[2]!, '2').writeHead).toHaveBeenCalledWith(...leadsTo('2'))
      })

      describe('binds what follows to the app', () => {
        const proxies: jest.Mock[] = []
        const visit = (
          cookie: string,
          headers = {},
          other = {},
        ): { req: Request; res: Response } => {
          const res = Object.assign(mockErrorResponse(), { setHeader: jest.fn() })
          const req = {
            method: 'GET',
            params: { appId: 'grafana' },
            url: '/api',
            headers: { host: 'boat:3000', cookie, ...headers },
            ...other,
          } as unknown as Request
          registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
          return { req, res }
        }
        const asPage = { accept: 'text/html', 'sec-fetch-dest': 'iframe' }
        const PATH = '/plugins/signalk-embedded-webapp-proxy/proxy/'

        beforeEach(() => {
          proxies.length = 0
          mockCreateProxyMiddleware.mockImplementation(() => {
            proxies.push(jest.fn())
            return proxies.at(-1) as unknown as MockProxyMiddleware
          })
          plugin.start({ apps }, jest.fn())
        })

        const cookiesFor = (host: string, id = ids[0]!, place = 'grafana'): string[] => {
          const res = open(id, place, { host })
          const headers = (res.writeHead as jest.Mock).mock.calls[0]![1] as Record<string, string[]>
          return headers['Set-Cookie']!
        }
        const cookieFor = (host: string): string => cookiesFor(host).at(-1)!

        it.each([
          ['same-origin', 'http://other/', true],
          ['none', undefined, true], // typed, or a bookmark
          ['cross-site', 'http://boat:3000/admin/', false],
          ['same-site', undefined, false], // another port, for example
          // Browsers do not say it on a local network without https.
          [undefined, 'http://boat:3000/admin/?app=grafana', true],
          [undefined, 'http://outer:3000/admin/', true], // as an app of another server
          [undefined, 'http://boat.local/admin/', true], // behind two web servers
          [undefined, 'http://boat:3001/admin/', false],
          [undefined, 'http://other/?http://boat:3000/', false],
          [undefined, 'http://', false],
          [undefined, 'file:///boat.html', false],
          [undefined, undefined, false],
        ])('only when Signal K or the user leads there (%s, %s)', (site, referer, isBound) => {
          const headers = {
            host: 'boat:3000',
            'x-forwarded-host': 'boat.local,, outer:3000',
            'sec-fetch-site': site,
            referer,
          }
          const { writeHead } = open(ids[0]!, 'grafana', headers)
          expect(writeHead).toHaveBeenCalledWith(...leadsTo('grafana'))
          const sent = (writeHead as jest.Mock).mock.calls[0]![1] as object
          // The app does not get to know the address of the panel.
          expect(sent).toHaveProperty('Referrer-Policy', 'no-referrer')
          expect('Set-Cookie' in sent).toBe(isBound)
        })

        it('with a cookie that the app does not get', () => {
          const [pair, ...attributes] = cookieFor('boat:3000').split('; ')
          expect(pair).toMatch(new RegExp(`^ewp-app-[0-9a-f]{8}-grafana=${ids[0]}$`))
          expect(attributes).toEqual([`Path=${PATH}`, 'HttpOnly', 'SameSite=Lax'])
          const { req } = visit(`a=1; ${pair}; b="x=y"; ewp-app`)
          expect(proxies[0]).toHaveBeenCalledTimes(1)
          expect(req.headers.cookie).toBe('a=1; b="x=y"; ewp-app')
          expect(visit(pair!).req.headers).toEqual({ host: 'boat:3000' })
          expect(proxies[0]).toHaveBeenCalledTimes(2)
        })

        it('so that another app at the same address gets nothing from its pages', () => {
          const [pair] = cookieFor('boat:3000').split(';')
          plugin.start({ apps: [{ ...apps[0], url: 'http://localhost:9000' }] }, jest.fn())
          const current = (): jest.Mock => proxies.at(-1)!
          for (const headers of [{}, asPage, { ...asPage, 'sec-fetch-dest': 'empty' }]) {
            const { res } = visit(`${pair}; session=secret`, headers)
            expect(res.writeHead).toHaveBeenCalledWith(409, expect.anything())
            // One page must not open the way for the others.
            expect(res.setHeader).not.toHaveBeenCalled()
          }
          expect(current()).not.toHaveBeenCalled()

          // Only the user does, and only for the app that the page has named.
          const page = (visit(pair!, asPage).res.end as jest.Mock).mock.calls[0]![0] as string
          expect(page).toContain('“Grafana” is at this address now.')
          expect(page).toContain('>Open “Grafana”</button>')
          const named = / data-app="(\w+)"/.exec(page)![1]!
          const click = (app: string, method = 'POST'): { res: Response; setHeader: jest.Mock } => {
            const setHeader = jest.fn()
            const res = Object.assign(mockErrorResponse(), { setHeader })
            const req = {
              method,
              params: { appId: 'grafana' },
              ...checkOf(app, { again: true, host: 'boat:3000' }),
              headers: { host: 'boat:3000', cookie: pair },
            } as unknown as Request
            registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
            return { res, setHeader }
          }
          // Asking changes nothing.
          expect(click(named, 'GET').setHeader).not.toHaveBeenCalled()
          // The page knows no app, or the settings were changed once more.
          expect(click('').setHeader).not.toHaveBeenCalled()
          const other = click('another')
          expect(other.setHeader).not.toHaveBeenCalled()
          expect(errorBody(other.res)).toMatchObject({ reason: 'changed' })

          const { res, setHeader } = click(named)
          expect(res.end).toHaveBeenCalledWith(readyOf({ host: 'boat:3000' }))
          const [, cookies] = setHeader.mock.calls[0] as [string, string[]]
          visit(cookies[0]!.split(';')[0]!, asPage)
          expect(current()).toHaveBeenCalledTimes(1)
        })

        it('and says so on pages that were opened when there was no app', () => {
          const [pair] = cookieFor('boat:3000').split(';')
          const appOn = (page: Response): string | undefined =>
            /data-app="([^"]*)"/.exec((page.end as jest.Mock).mock.calls[0]![0] as string)?.[1]
          plugin.start({ apps: [] }, jest.fn())
          expect(appOn(visit(pair!, asPage).res)).toBe(ids[0])
          expect(appOn(visit('', asPage).res)).toBe('')
          void plugin.stop()
          expect(appOn(visit(pair!, asPage).res)).toBe(ids[0])
          expect(appOn(visit('', asPage).res)).toBe('')
        })

        it('but not somebody who has opened the address without the panel', () => {
          const res = Object.assign(mockErrorResponse(), { setHeader: jest.fn() })
          const req = {
            method: 'GET',
            params: { appId: 'grafana' },
            ...checkOf('', { again: true, host: 'boat:3000' }),
            headers: { host: 'boat:3000' },
          } as unknown as Request
          registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
          expect(res.end).toHaveBeenCalledWith(readyOf({ host: 'boat:3000' }))
          expect(res.setHeader).not.toHaveBeenCalled()
        })

        describe('however its address is written', () => {
          const ask = (
            written: string,
            cookie: string,
            address: object = { url: '/' },
          ): Response => {
            const res = Object.assign(mockErrorResponse(), { setHeader: jest.fn() })
            const req = {
              method: 'GET',
              params: { appId: written },
              ...address,
              headers: { host: 'boat:3000', cookie },
            } as unknown as Request
            registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
            return res
          }
          const isRefused = (res: Response): boolean =>
            (res.writeHead as jest.Mock).mock.calls[0]?.[0] === 409

          it('by its number, or with other letters', () => {
            const cookie = cookieFor('boat:3000').split(';')[0]!
            for (const written of ['grafana', 'Grafana', '0']) {
              expect(isRefused(ask(written, cookie))).toBe(false)
            }
            expect(proxies[0]).toHaveBeenCalledTimes(3)
            plugin.start({ apps: [{ ...apps[0], url: 'http://localhost:9000' }] }, jest.fn())
            for (const written of ['grafana', 'Grafana', '0']) {
              expect(isRefused(ask(written, cookie))).toBe(true)
            }
            expect(proxies.at(-1)).not.toHaveBeenCalled()

            // The user's decision is for the place, whichever way it is written.
            const list = { json: jest.fn() } as unknown as Response
            registeredGetHandlers.get('/apps')!({} as Request, list)
            const [{ id }] = (list.json as jest.Mock).mock.calls[0][0] as [{ id: string }]
            for (const written of ['grafana', '0']) {
              const again = ask(written, cookie, {
                method: 'POST',
                ...checkOf(id, { again: true, host: 'boat:3000', place: written }),
              })
              const [, cookies] = (again.setHeader as jest.Mock).mock.calls[0] as [string, string[]]
              const bound = cookies.map((line) => line.split(';')[0]).join('; ')
              expect(bound.match(/-(grafana|0)=/g)?.sort()).toEqual(['-0=', '-grafana='])
              expect(isRefused(ask('0', bound))).toBe(false)
              expect(isRefused(ask('grafana', bound))).toBe(false)
            }
          })

          it('by its name and its number, when it is opened again', () => {
            // It had no name when it was opened, and other settings.
            plugin.start({ apps: [{ ...apps[0], appPath: '', timeout: 5000 }] }, jest.fn())
            const res = { json: jest.fn() } as unknown as Response
            registeredGetHandlers.get('/apps')!({} as Request, res)
            const [{ id }] = (res.json as jest.Mock).mock.calls[0][0] as [{ id: string }]
            const before = cookiesFor('boat:3000', id, '0')
            expect(before).toHaveLength(1)
            const jar = new Map<string, string>()
            const keep = (lines: string[]): string => {
              for (const line of lines)
                jar.set(...(line.split(';')[0]!.split('=') as [string, string]))
              return [...jar].map((pair) => pair.join('=')).join('; ')
            }
            keep(before)
            plugin.start({ apps }, jest.fn())
            const cookie = keep(cookiesFor('boat:3000'))
            expect(isRefused(ask('grafana', cookie))).toBe(false)
            expect(isRefused(ask('0', cookie))).toBe(false)
          })

          it('also when it had no name before', () => {
            const byNumber = cookieFor('boat:3000').replace(/-grafana=.*/, `-0=${ids[0]}`)
            expect(isRefused(ask('0', byNumber))).toBe(false)
            // The number belongs to another app now, which has a name.
            plugin.start({ apps: [{ ...apps[0], url: 'http://localhost:9000' }] }, jest.fn())
            expect(isRefused(ask('0', byNumber))).toBe(true)
          })

          it('without sending the cookies of the other apps along', () => {
            const cookie = cookieFor('boat:3000').split(';')[0]!
            const other = cookie.replace(/-grafana=.*/, '-other=its-id')
            const { req } = visit(`a=1; ${other}; ${cookie}`)
            expect(proxies[0]).toHaveBeenCalledTimes(1)
            expect(req.headers.cookie).toBe('a=1')
          })
        })

        it('and leaves the checks of another Signal K server to that one', () => {
          const { url: check } = checkOf('its-own', { host: '127.0.0.1:3001', place: '0' })
          const inner = `${check}&via=${ids[0]!}`
          const plugins = '/plugins/signalk-embedded-webapp-proxy/proxy'
          for (const url of [
            // The whole server is an app here, or only one of its apps.
            `${plugins}/0${inner}`,
            inner,
          ]) {
            const res = Object.assign(mockErrorResponse(), { setHeader: jest.fn() })
            const req = {
              method: 'GET',
              params: { appId: 'grafana' },
              url,
              originalUrl: `${plugins}/grafana${url}`,
              headers: { host: 'boat:3000' },
            } as unknown as Request
            registeredHandlers.get('/proxy/:appId')!(req, res, jest.fn())
            expect(res.writeHead).not.toHaveBeenCalled()
          }
          expect(proxies[0]).toHaveBeenCalledTimes(2)
        })

        describe('also when it is another Signal K server', () => {
          const INNER = '/plugins/x/proxy/0'
          const OUTER = 'aaaaaaaaaaaa'
          const THIRD = 'bbbbbbbbbbbb'
          const hooks = (): Record<'proxyReq' | 'proxyRes', (...args: unknown[]) => void> =>
            (mockCreateProxyMiddleware.mock.calls[0]![0] as { on: never }).on

          it('which gets to know through which app its pages are requested', () => {
            const wayFor = (headers: object, originalUrl = `${PATH}grafana/`): unknown => {
              const setHeader = jest.fn()
              const req = { method: 'GET', originalUrl, headers, socket: {} }
              hooks().proxyReq({ setHeader, once: jest.fn() }, req)
              return new Map(setHeader.mock.calls as [string, string][]).get('x-ewp-via')
            }
            const page = { accept: 'text/html', 'sec-fetch-dest': 'document' }
            expect(wayFor(page)).toBe(ids[0])
            expect(wayFor({ ...page, 'x-ewp-via': OUTER })).toBe(`${OUTER}.${ids[0]}`)
            expect(wayFor({ ...page, 'x-ewp-via': '"><script>' })).toBe(ids[0])
            expect(
              wayFor({}, `${PATH}grafana${INNER}/__ewp-check__?at=cccccccccccc&via=${ids[0]!}`),
            ).toBe(ids[0])
            // It is of no use for anything else.
            expect(wayFor({ accept: '*/*' })).toBeUndefined()
          })

          it.each(['GET', 'POST'])('and only gets the checks of its own pages (%s)', (method) => {
            const AT = 'at=cccccccccccc'
            const request = (rest: string, headers = {}, cookie = 'session=secret'): Response =>
              visit(cookie, headers, { method, originalUrl: `${PATH}grafana${rest}` }).res
            const check = (via: string, headers = {}, cookie?: string): Response =>
              request(`${INNER}/__ewp-check__?${AT}&app=2${via && `&via=${via}`}`, headers, cookie)
            const [mine] = ids as [string]
            const deep = Array.from({ length: 30 }, () => OUTER).join('.')
            check(mine)
            check(`${mine}.${THIRD}`) // of a server behind it
            check(`${OUTER}.${mine}`, { 'x-ewp-via': OUTER })
            check(`${deep}.${mine}`, { 'x-ewp-via': deep })
            // These are not checks.
            request(`/login?${AT}`)
            request('/__ewp-check__')
            request('/__ewp-check__?at=home')
            request(`/__ewp-check__?${AT}`)
            expect(proxies[0]).toHaveBeenCalledTimes(8)
            for (const res of [
              check(THIRD),
              check(`${OUTER}.${mine}`),
              check(mine, { 'x-ewp-via': OUTER }),
              check(`${THIRD}.${mine}`, { 'x-ewp-via': OUTER }),
            ]) {
              expect(res.writeHead).toHaveBeenCalledWith(409, expect.anything())
              expect(errorBody(res)).toEqual({ error: expect.any(String), reason: 'changed' })
            }
            // The browser has opened another app here since. That is gone, but not its cookies.
            const since = `${cookieFor('boat:3000').replace(/=.*/, '=other')}; session=secret`
            expect(errorBody(check(mine, {}, since))).toMatchObject({ reason: 'other-opened' })
            expect(errorBody(check(THIRD, {}, since))).toMatchObject({ reason: 'changed' })
            expect(proxies[0]).toHaveBeenCalledTimes(8)
          })

          it.each([
            [`${INNER}/__ewp-check__?at=cccccccccccc&via=${THIRD}`, false],
            [`${INNER}/__ewp-check__?at=cccccccccccc&via=${THIRD}&again`, true],
            ['/login?next=/__ewp-check__', true],
          ])('and only the user makes the browser ask for a password (%s)', (url, isPassedOn) => {
            const headers = { 'www-authenticate': 'Basic', 'set-cookie': ['login=renewed'] }
            const answer = Object.assign(new EventEmitter(), { headers, pipe: jest.fn() })
            const res = { writeHead: jest.fn(), on: jest.fn() }
            const req = { method: 'GET', originalUrl: `${PATH}grafana${url}`, headers: {} }
            hooks().proxyRes(answer, req, res)
            const [, sent] = res.writeHead.mock.calls[0] as [number, object]
            expect(sent).toHaveProperty('set-cookie', ['login=renewed'])
            expect('www-authenticate' in sent).toBe(isPassedOn)
          })
        })

        it('without getting in the way of another Signal K server', () => {
          // The same host with another port, or one that is an app here itself.
          const [other] = cookieFor('boat:3001').split(';')
          const { req } = visit(`${other!.replace(/=.*/, '=its-own-app')}`)
          expect(proxies[0]).toHaveBeenCalledTimes(1)
          expect(req.headers.cookie).toContain('its-own-app')
        })
      })

      it('leads to the same app after a change of the order', () => {
        plugin.start({ apps: [apps[1], apps[0]] }, jest.fn())
        expect(open(ids[0]!, 'grafana').writeHead).toHaveBeenCalledWith(...leadsTo('grafana'))
        expect(open(ids[1]!, '1').writeHead).toHaveBeenCalledWith(...leadsTo('0'))
      })

      it.each([
        ['another address', [{ ...apps[0], url: 'http://localhost:9000' }]],
        // They may have other settings than the one that was meant.
        ['another name', [{ ...apps[0], appPath: 'charts' }]],
        ['no name', [{ ...apps[0], appPath: '' }]],
      ])('leads to no other entry when it is gone (%s)', (_, left) => {
        plugin.start({ apps: left }, jest.fn())
        const res = open(ids[0]!, 'grafana')
        expect(res.writeHead).toHaveBeenCalledWith(409, expect.anything())
        expect(errorBody(res)).toMatchObject({ reason: 'changed' })
      })

      it('tells its error page about the app', () => {
        const ask = (id: string): Response => {
          const res = mockErrorResponse()
          const address = checkOf('', { again: true, route: `open/${id}` })
          const params = { id, place: 'grafana' }
          const req = { method: 'GET', params, ...address, headers: {} } as unknown as Request
          registeredGetHandlers.get('/open/:id/:place/__ewp-check__')!(req, res)
          return res
        }
        expect(ask(ids[0]!).end).toHaveBeenCalledWith(readyOf({ route: `open/${ids[0]!}` }))
        expect(errorBody(ask('gone'))).toMatchObject({ reason: 'changed' })
        void plugin.stop()
        expect(errorBody(ask(ids[0]!))).toMatchObject({ reason: 'not-started' })
      })

      it('leads to none of two entries that cannot be told apart', () => {
        plugin.start({ apps: [apps[1], apps[2], apps[0]] }, jest.fn())
        expect(open(ids[2]!, '2').writeHead).toHaveBeenCalledWith(409, expect.anything())
        expect(open(ids[1]!, '1').writeHead).toHaveBeenCalledWith(...leadsTo('1'))
      })

      it('leads to no entry that is reached in another way than before', () => {
        for (const change of [{ allowSelfSigned: true }, { rewritePaths: true }, { timeout: 5 }]) {
          plugin.start({ apps: [{ ...apps[0], ...change }] }, jest.fn())
          expect(open(ids[0]!, 'grafana').writeHead).toHaveBeenCalledWith(409, expect.anything())
        }
        // The name on screen does not matter.
        plugin.start({ apps: [{ ...apps[0], name: 'Charts' }] }, jest.fn())
        expect(open(ids[0]!, 'grafana').writeHead).toHaveBeenCalledWith(...leadsTo('grafana'))
      })

      it('waits for the plugin', () => {
        void plugin.stop()
        expect(errorBody(open(ids[0]!, 'grafana'))).toMatchObject({ reason: 'not-started' })
        const page = open(ids[0]!, 'grafana', { accept: 'text/html', 'sec-fetch-dest': 'iframe' })
        expect((page.end as jest.Mock).mock.calls[0][0]).toContain('data-opens-itself>')
      })
    })

    it('removes "Expect", for which the proxy library would skip its hook', () => {
      const proxy = jest.fn() as unknown as MockProxyMiddleware
      mockCreateProxyMiddleware.mockReturnValue(proxy)
      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)
      const req = {
        params: { appId: '0' },
        url: '/',
        headers: { expect: '100-continue', accept: '*/*' },
      } as unknown as Request
      registeredHandlers.get('/proxy/:appId')!(req, {} as Response, jest.fn())
      expect(proxy).toHaveBeenCalled()
      expect(req.headers).toEqual({ accept: '*/*' })
    })

    it('returns 503 after plugin is stopped', () => {
      const dummyProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)

      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)
      void plugin.stop()

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = { params: { appId: '0' } } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      expect(mockRes.writeHead).toHaveBeenCalledWith(503, expect.anything())
    })

    it('HTTP /__root__ dispatch routes to pair.root, not pair.main', () => {
      // When the app has a base path AND rewritePaths is enabled, the plugin
      // creates a second host-only proxy. /__root__/<path> requests must be
      // stripped of the marker and dispatched to that second proxy so the
      // request hits the upstream host's root, not its base path.
      const mainProxy: MockProxyMiddleware = jest.fn()
      const rootProxy: MockProxyMiddleware = jest.fn()
      // First call → main (with rewrite enabled), second call → root (host-only)
      mockCreateProxyMiddleware.mockReturnValueOnce(mainProxy).mockReturnValueOnce(rootProxy)

      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              rewritePaths: true,
              appPath: 'grafana',
            },
          ],
        },
        jest.fn(),
      )
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = {
        params: { appId: 'grafana' },
        url: '/__root__/plugins/some-other/ws',
        headers: {},
      } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)

      // The root proxy received the call with the __root__ marker stripped.
      expect(rootProxy).toHaveBeenCalledTimes(1)
      expect(mainProxy).not.toHaveBeenCalled()
      expect(mockReq.url).toBe('/plugins/some-other/ws')
    })

    it('HTTP /__root__ on an app without a root pair returns 404', () => {
      // When path is '/' or rewritePaths is false, no root pair is created.
      // A /__root__ URL targeting such an app must 404 rather than fall back
      // to the main proxy with a stripped marker that would silently misroute.
      const mainProxy: MockProxyMiddleware = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(mainProxy)

      plugin.start({ apps: [{ name: 'A', url: 'http://localhost:9000' }] }, jest.fn())
      plugin.registerWithRouter!(mockRouter)

      const handler = registeredHandlers.get('/proxy/:appId')!
      const mockReq = {
        params: { appId: '0' },
        url: '/__root__/anything',
        headers: {},
      } as unknown as Request
      const mockRes = mockErrorResponse()
      const mockNext = jest.fn()

      handler(mockReq, mockRes, mockNext)
      expect(mockRes.writeHead).toHaveBeenCalledWith(404, expect.anything())
      expect(mainProxy).not.toHaveBeenCalled()
    })
  })

  describe('WebSocket upgrade header rewriting (proxyReqWs)', () => {
    beforeEach(() => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
    })

    it('registers a proxyReqWs hook on every proxy', () => {
      plugin.start(oneApp(), jest.fn())

      const options = (mockCreateProxyMiddleware.mock.calls[0] as [Record<string, unknown>])[0]
      const on = options['on'] as Record<string, unknown>
      expect(typeof on['proxyReqWs']).toBe('function')
    })

    it('applies X-Forwarded-* headers with ws/wss protocol on upgrade', () => {
      plugin.start(oneApp(), jest.fn())

      const proxyReqWs = extractProxyReqWsHandler()
      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      const mockReq = {
        socket: { remoteAddress: '10.0.0.8', encrypted: false },
        headers: { host: 'signalk.local:3000' },
      }

      proxyReqWs(mockProxyReq, mockReq)

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Real-IP']).toBe('10.0.0.8')
      expect(headerMap['X-Forwarded-For']).toBe('10.0.0.8')
      // RFC 7239 / http-proxy's built-in xfwd pass uses ws/wss for upgrades.
      expect(headerMap['X-Forwarded-Proto']).toBe('ws')
      expect(headerMap['X-Forwarded-Host']).toBe('signalk.local:3000')
    })

    it('uses wss when the incoming socket is TLS-encrypted', () => {
      plugin.start(oneApp(), jest.fn())

      const proxyReqWs = extractProxyReqWsHandler()
      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqWs(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.9', encrypted: true },
        headers: { host: 'signalk.local:3443' },
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-Proto']).toBe('wss')
    })

    it('rewrites Origin to the target origin when the request carries Origin', () => {
      plugin.start(oneApp({ url: 'https://127.0.0.1:9443' }), jest.fn())

      const proxyReqWs = extractProxyReqWsHandler()
      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqWs(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.10', encrypted: true },
        headers: {
          host: 'signalk.local:3443',
          origin: 'https://signalk.local:3443',
        },
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      // Target Host = 127.0.0.1:9443 (non-default https port), so Origin must match.
      expect(headerMap['Origin']).toBe('https://127.0.0.1:9443')
      expect(headerMap['X-Forwarded-Host']).toBe('signalk.local:3443')
    })

    it('leaves Origin untouched on upgrade when request has no Origin header', () => {
      plugin.start(oneApp({ url: 'https://127.0.0.1:9443' }), jest.fn())

      const proxyReqWs = extractProxyReqWsHandler()
      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqWs(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.11', encrypted: true },
        headers: { host: 'signalk.local:3443' },
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      expect(setCalls.find(([k]) => k === 'Origin')).toBeUndefined()
    })

    it('overwrites a client-supplied X-Forwarded-For with the observed remote address on upgrade', () => {
      // Same protection as the HTTP path — see the proxyReq sibling test.
      plugin.start(oneApp(), jest.fn())

      const proxyReqWs = extractProxyReqWsHandler()
      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqWs(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.12' },
        headers: { 'x-forwarded-for': '192.168.1.1, evil' },
      })

      const setCalls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(setCalls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-For']).toBe('10.0.0.12')
    })
  })

  describe('WebSocket upgrade handling', () => {
    let mockServer: EventEmitter
    let dummyProxy: MockProxyMiddleware
    let appWithServer: ServerAPIWithServer

    beforeEach(() => {
      mockServer = new EventEmitter()
      appWithServer = {
        server: mockServer as unknown as Server,
        error: jest.fn(),
      } as unknown as ServerAPIWithServer
      dummyProxy = jest.fn() as MockProxyMiddleware
      dummyProxy.upgrade = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(dummyProxy)
    })

    it('registers upgrade handler on server when server is available', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      expect(mockServer.listenerCount('upgrade')).toBe(1)
    })

    it('forwards upgrade requests matching plugin path and strips prefix', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0/api/websocket/exec',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/api/websocket/exec')
    })

    it('connects a page only to the app it belongs to', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp({ appPath: 'tool' }), jest.fn())
      const socket = { write: jest.fn(), end: jest.fn() }
      const connect = (cookie: string): IncomingMessage => {
        const url = '/plugins/signalk-embedded-webapp-proxy/proxy/0/ws'
        const req = { url, headers: { cookie } } as unknown as IncomingMessage
        mockServer.emit('upgrade', req, socket, Buffer.alloc(0))
        return req
      }
      const ours = `ewp-app-${createHash('sha256').update('').digest('hex').slice(0, 8)}-0`
      connect(`${ours}=another`)
      connect(`${ours.replace(/0$/, 'tool')}=another`)
      expect(dummyProxy.upgrade).not.toHaveBeenCalled()
      expect(socket.end).toHaveBeenCalled()
      expect(connect('a=1').headers.cookie).toBe('a=1')
      expect(dummyProxy.upgrade).toHaveBeenCalledTimes(1)
    })

    it('leaves connections to the new settings when its old listener cannot be removed', () => {
      // Signal K 2.13 starts plugins before its own WebSocket server, which then
      // takes the listeners that are there for itself.
      mockServer.removeListener = () => mockServer
      const [before, after] = [jest.fn(), jest.fn()].map((upgrade) =>
        Object.assign(jest.fn(), { upgrade }),
      )
      mockCreateProxyMiddleware
        .mockReturnValueOnce(before as unknown as MockProxyMiddleware)
        .mockReturnValueOnce(after as unknown as MockProxyMiddleware)
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())
      plugin.start(oneApp({ url: 'http://localhost:9001' }), jest.fn())
      const socket = { write: jest.fn(), end: jest.fn() }
      const connect = (): void => {
        const url = '/plugins/signalk-embedded-webapp-proxy/proxy/0/ws'
        mockServer.emit('upgrade', { url, headers: {} }, socket, Buffer.alloc(0))
      }
      connect()
      expect(before!.upgrade).not.toHaveBeenCalled()
      expect(after!.upgrade).toHaveBeenCalledTimes(1)
      expect(socket.end).not.toHaveBeenCalled()
      void plugin.stop()
      // Both listeners are still there. A second answer would be an error that
      // nobody handles, and end the server.
      const closing = Object.assign(socket, { writableEnded: false })
      closing.end.mockImplementation(() => (closing.writableEnded = true))
      connect()
      expect(after!.upgrade).toHaveBeenCalledTimes(1)
      expect(socket.write).toHaveBeenCalledTimes(1)
      expect(socket.end).toHaveBeenCalledTimes(1)
    })

    it('routes upgrade to correct proxy by index', () => {
      const proxy0: MockProxyMiddleware = jest.fn()
      proxy0.upgrade = jest.fn()
      const proxy1: MockProxyMiddleware = jest.fn()
      proxy1.upgrade = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(proxy0).mockReturnValueOnce(proxy1)

      const plugin = pluginFactory(appWithServer)
      plugin.start(
        {
          apps: [
            { name: 'A', url: 'http://host-a:8080' },
            { name: 'B', url: 'http://host-b:3000' },
          ],
        },
        jest.fn(),
      )

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/1/api/websocket/exec',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(proxy1.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(proxy0.upgrade).not.toHaveBeenCalled()
      expect(mockReq.url).toBe('/api/websocket/exec')
    })

    it('sets url to / when upgrade request matches only prefix', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/')
    })

    it('preserves query string on upgrade path', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0/api/websocket/exec?token=abc&endpointId=1',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/api/websocket/exec?token=abc&endpointId=1')
    })

    it('resolves appId correctly when query string is on appId segment', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0?token=abc',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/?token=abc')
    })

    it('resolves appPath correctly when query string is present', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(
        { apps: [{ name: 'P', url: 'http://localhost:9000', appPath: 'portainer' }] },
        jest.fn(),
      )

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/portainer?token=abc',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/?token=abc')
    })

    it('strips invalid header names before forwarding upgrade requests', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0/api/websocket/exec',
        headers: {
          upgrade: 'websocket',
          'primus::req::backup': {},
          connection: 'Upgrade',
        },
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(mockReq.headers).not.toHaveProperty('primus::req::backup')
      expect(mockReq.headers).toHaveProperty('upgrade', 'websocket')
      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
    })

    it('ignores upgrade requests not matching plugin path', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = { url: '/signalk/v1/stream' } as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).not.toHaveBeenCalled()
    })

    it('routes upgrade via appPath', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(
        { apps: [{ name: 'P', url: 'http://localhost:9000', appPath: 'portainer' }] },
        jest.fn(),
      )

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/portainer/api/websocket/exec',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = {} as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(dummyProxy.upgrade).toHaveBeenCalledWith(mockReq, mockSocket, mockHead)
      expect(mockReq.url).toBe('/api/websocket/exec')
    })

    it('returns 404 for upgrade requests with unknown appPath', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/unknown/api/websocket/exec',
      } as IncomingMessage
      const mockSocket = { write: jest.fn(), end: jest.fn() } as unknown as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      const mockSocketAny = mockSocket as unknown as { write: jest.Mock; end: jest.Mock }
      expect(dummyProxy.upgrade).not.toHaveBeenCalled()
      expect(mockSocketAny.write).toHaveBeenCalledWith(
        'HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n',
      )
      expect(mockSocketAny.end).toHaveBeenCalled()
    })

    it('returns 404 for upgrade requests with out-of-range index', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn()) // only 1 app → index 0 valid, index 1 invalid

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/1/api/websocket/exec',
      } as IncomingMessage
      const mockSocket = { write: jest.fn(), end: jest.fn() } as unknown as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      const mockSocketAny = mockSocket as unknown as { write: jest.Mock; end: jest.Mock }
      expect(dummyProxy.upgrade).not.toHaveBeenCalled()
      expect(mockSocketAny.write).toHaveBeenCalledWith(
        'HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n',
      )
      expect(mockSocketAny.end).toHaveBeenCalled()
    })

    it('removes upgrade handler on stop', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      expect(mockServer.listenerCount('upgrade')).toBe(1)

      void plugin.stop()

      expect(mockServer.listenerCount('upgrade')).toBe(0)
    })

    it('does not register upgrade handler when no apps are configured', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start({ apps: [] }, jest.fn())

      expect(mockServer.listenerCount('upgrade')).toBe(0)
    })

    it('does not invoke proxy upgrade when the HTTP server is unavailable', () => {
      // App without a server property: no listener is registered so upgrade is
      // never dispatched, and the plugin warns that WS support is unavailable.
      const noServerError = jest.fn()
      const noServerApp = { error: noServerError } as unknown as ServerAPIWithServer
      const plugin = pluginFactory(noServerApp)
      plugin.start(oneApp(), jest.fn())

      expect(dummyProxy.upgrade).not.toHaveBeenCalled()
      expect(noServerError).toHaveBeenCalledWith(expect.stringContaining('WebSocket support'))
      expect(plugin.statusMessage?.()).toContain('WebSocket support unavailable')
    })

    it('re-starting replaces the upgrade listener instead of leaking the previous one', () => {
      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())
      expect(mockServer.listenerCount('upgrade')).toBe(1)

      // Second start (e.g. config save) must not accumulate listeners
      plugin.start(oneApp(), jest.fn())
      expect(mockServer.listenerCount('upgrade')).toBe(1)
    })

    it('WS /__root__ dispatch routes to pair.root, not pair.main', () => {
      // Mirror of the HTTP test: when an app has a base path AND
      // rewritePaths is true, /__root__/<path> WebSocket upgrades must reach
      // the host-only proxy with the marker stripped.
      const mainProxy: MockProxyMiddleware = jest.fn()
      mainProxy.upgrade = jest.fn()
      const rootProxy: MockProxyMiddleware = jest.fn()
      rootProxy.upgrade = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(mainProxy).mockReturnValueOnce(rootProxy)

      const plugin = pluginFactory(appWithServer)
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              rewritePaths: true,
              appPath: 'grafana',
            },
          ],
        },
        jest.fn(),
      )

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/grafana/__root__/plugins/some-other/ws',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = { write: jest.fn(), end: jest.fn() } as unknown as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      expect(rootProxy.upgrade).toHaveBeenCalledTimes(1)
      expect(mainProxy.upgrade).not.toHaveBeenCalled()
      expect(mockReq.url).toBe('/plugins/some-other/ws')
    })

    it('WS /__root__ on an app without a root pair returns 404', () => {
      // Same defensive check as the HTTP test: a /__root__ URL targeting
      // an app where no host-only proxy was created must not fall through
      // to the main proxy.
      const mainProxy: MockProxyMiddleware = jest.fn()
      mainProxy.upgrade = jest.fn()
      mockCreateProxyMiddleware.mockReturnValue(mainProxy)

      const plugin = pluginFactory(appWithServer)
      plugin.start(oneApp(), jest.fn())

      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0/__root__/anything',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = { write: jest.fn(), end: jest.fn() } as unknown as Socket
      const mockHead = Buffer.alloc(0)

      mockServer.emit('upgrade', mockReq, mockSocket, mockHead)

      const sockAny = mockSocket as unknown as { write: jest.Mock; end: jest.Mock }
      expect(mainProxy.upgrade).not.toHaveBeenCalled()
      expect(sockAny.write).toHaveBeenCalledWith(
        'HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n',
      )
    })

    it('upgrade handler from previous start does not observe new-config state', () => {
      // Lifecycle invariant: each start() captures its proxies/apps in a
      // closure-local snapshot. The rebuild removes the old listener, but
      // Signal K 2.13 can keep it. It then must not mix old and new state,
      // and not answer for the new listener, which gets the same request.
      const firstProxy: MockProxyMiddleware = jest.fn()
      firstProxy.upgrade = jest.fn()
      const secondProxy: MockProxyMiddleware = jest.fn()
      secondProxy.upgrade = jest.fn()
      mockCreateProxyMiddleware.mockReturnValueOnce(firstProxy).mockReturnValueOnce(secondProxy)

      const plugin = pluginFactory(appWithServer)
      plugin.start({ apps: [{ name: 'A', url: 'http://host-a:8080' }] }, jest.fn())
      const firstHandler = mockServer.listeners('upgrade')[0] as (
        req: IncomingMessage,
        s: Socket,
        h: Buffer,
      ) => void

      // Second start with a DIFFERENT app at index 0
      plugin.start({ apps: [{ name: 'B', url: 'http://host-b:8080' }] }, jest.fn())

      // Fire the first listener manually, like a server that has kept it.
      const mockReq = {
        url: '/plugins/signalk-embedded-webapp-proxy/proxy/0/ws',
        headers: {},
      } as unknown as IncomingMessage
      const mockSocket = { write: jest.fn(), end: jest.fn() } as unknown as Socket
      firstHandler(mockReq, mockSocket, Buffer.alloc(0))

      expect(firstProxy.upgrade).not.toHaveBeenCalled()
      expect(secondProxy.upgrade).not.toHaveBeenCalled()
      const { write, end } = mockSocket as unknown as { write: jest.Mock; end: jest.Mock }
      expect(write).not.toHaveBeenCalled()
      expect(end).not.toHaveBeenCalled()
    })
  })

  describe('proxy error handling', () => {
    it('configures an error handler on the proxy', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      const on = options['on'] as Record<string, unknown>
      expect(on['error']).toBeDefined()
      expect(typeof on['error']).toBe('function')
    })

    it('error handler returns 502 without leaking details', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      const on = options['on'] as Record<string, unknown>
      const errorHandler = on['error'] as (err: Error, req: Request, res: Response) => void

      const mockReq = {} as Request
      const mockRes = {
        headersSent: false,
        writeHead: jest.fn(),
        end: jest.fn(),
      } as unknown as Response

      errorHandler(new Error('ECONNREFUSED'), mockReq, mockRes)

      expect(mockError).toHaveBeenCalledWith(
        'Web proxy error for \"Test App\" (http://localhost:9000): ECONNREFUSED',
      )
      expect(mockRes.writeHead).toHaveBeenCalledWith(
        502,
        expect.objectContaining({ 'Content-Type': 'application/json' }),
      )
      const body = errorBody(mockRes)
      expect(body['error']).toBe('Application is not reachable')
      expect(body).not.toHaveProperty('detail')
    })

    describe('while an app is down', () => {
      type ErrorHandler = (err: Error, req: Request, res: Response) => void
      const pageLoad = {
        method: 'GET',
        headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' },
      } as unknown as Request
      const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      let onError: ErrorHandler
      let onProxyReq: ProxyReqFn

      beforeEach(() => {
        mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
        plugin.start(oneApp({ name: 'Grafana' }), jest.fn())
        const on = mockCreateProxyMiddleware.mock.calls[0]![0]['on'] as Record<string, unknown>
        onError = on['error'] as ErrorHandler
        onProxyReq = extractProxyReqHandler()
      })

      const pageFor = (req: Request, err: Error): string => {
        const res = mockErrorResponse()
        onError(err, req, res)
        return (res.end as jest.Mock).mock.calls[0][0] as string
      }

      it('explains the problem on a page a person can read', () => {
        const page = pageFor(pageLoad, refused)
        expect(page).toContain('Grafana is not available right now')
        expect(page).toContain('no app is running at this address')
      })

      it('logs a repeating problem once a minute, not once per request', () => {
        const now = jest.spyOn(Date, 'now').mockReturnValue(0)
        try {
          for (let i = 0; i < 5; i++) pageFor(pageLoad, refused)
          expect(mockError).toHaveBeenCalledTimes(1)
          pageFor(pageLoad, new Error('something else'))
          expect(mockError).toHaveBeenCalledTimes(2)
          pageFor(pageLoad, refused) // in turns with the other one
          expect(mockError).toHaveBeenCalledTimes(2)
          now.mockReturnValue(60_000)
          pageFor(pageLoad, new Error('something else'))
          expect(mockError).toHaveBeenCalledTimes(3)
          for (let i = 0; i < 30; i++) pageFor(pageLoad, new Error(`error ${i}`))
          expect(mockError).toHaveBeenCalledTimes(33)
          pageFor(pageLoad, new Error('error 29'))
          expect(mockError).toHaveBeenCalledTimes(33)
        } finally {
          now.mockRestore()
        }
      })

      it('gives up on a device that does not accept the connection', () => {
        jest.useFakeTimers()
        try {
          const socket = Object.assign(new EventEmitter(), { connecting: true })
          const proxyReq = { setHeader: jest.fn(), once: jest.fn(), destroy: jest.fn(), socket }
          const req = { ...pageLoad, socket: {} } as unknown as Request
          onProxyReq(proxyReq, req)
          jest.advanceTimersByTime(9_999)
          expect(proxyReq.destroy).not.toHaveBeenCalled()
          jest.advanceTimersByTime(1)
          expect(proxyReq.destroy).toHaveBeenCalledTimes(1)
          expect(pageFor(req, new Error('no connection'))).toContain('The device did not answer')
        } finally {
          jest.useRealTimers()
        }
      })

      it('also gives up on a device that accepts the connection but never the encryption', () => {
        jest.useFakeTimers()
        try {
          const socket = Object.assign(new EventEmitter(), { connecting: true })
          const proxyReq = {
            protocol: 'https:',
            setHeader: jest.fn(),
            once: jest.fn(),
            destroy: jest.fn(),
            socket,
          }
          onProxyReq(proxyReq, { ...pageLoad, socket: {} } as unknown as Request)
          socket.emit('connect')
          jest.advanceTimersByTime(10_000)
          expect(proxyReq.destroy).toHaveBeenCalledTimes(1)

          onProxyReq(proxyReq, { ...pageLoad, socket: {} } as unknown as Request)
          socket.emit('secureConnect')
          jest.advanceTimersByTime(60_000)
          expect(proxyReq.destroy).toHaveBeenCalledTimes(1)
        } finally {
          jest.useRealTimers()
        }
      })

      it('opens a page again by itself only where that cannot do harm', () => {
        const socket = Object.assign(new EventEmitter(), { connecting: true })
        const proxyReq = { setHeader: jest.fn(), once: jest.fn(), destroy: jest.fn(), socket }
        const hangUp = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
        const load = (originalUrl: string): Request => {
          const req = { ...pageLoad, socket: {}, originalUrl } as unknown as Request
          onProxyReq(proxyReq, req)
          return req
        }
        const path = '/plugins/signalk-embedded-webapp-proxy/proxy/0/'

        // The app has not got the request.
        expect(pageFor(load(`${path}login?code=1`), refused)).toContain('data-opens-itself>')
        // Neither if there is no network at all, where even connecting fails at once.
        const destroyed = { ...proxyReq, socket: { connecting: false, destroyed: true } }
        const offline = { ...pageLoad, socket: {}, originalUrl: `${path}a` } as unknown as Request
        onProxyReq(destroyed, offline)
        expect(pageFor(offline, refused)).toContain('data-opens-itself>')
        // The app may have got it.
        const login = load(`${path}login?code=1`)
        const start = load(path)
        socket.emit('connect')
        expect(pageFor(login, hangUp)).not.toContain('data-opens-itself>')
        expect(pageFor(start, hangUp)).toContain('data-opens-itself>')
        socket.emit('close')
      })

      it('also gives up on a device that does not answer a WebSocket', () => {
        jest.useFakeTimers()
        try {
          const options = mockCreateProxyMiddleware.mock.calls[0]![0] as {
            on: { proxyReqWs: (...args: unknown[]) => void }
          }
          const socket = Object.assign(new EventEmitter(), { connecting: true })
          // There is no socket yet when the hook is called.
          const proxyReq = Object.assign(new EventEmitter(), {
            setHeader: jest.fn(),
            destroy: jest.fn(),
            socket: undefined as unknown,
          })
          const connect = (): void => {
            options.on.proxyReqWs(proxyReq, { headers: {}, socket: {} })
            proxyReq.socket = socket
            proxyReq.emit('socket', socket)
          }
          connect()
          socket.emit('connect')
          jest.advanceTimersByTime(60_000)
          expect(proxyReq.destroy).not.toHaveBeenCalled()
          connect()
          jest.advanceTimersByTime(10_000)
          expect(proxyReq.destroy).toHaveBeenCalledTimes(1)
        } finally {
          jest.useRealTimers()
        }
      })

      it('lets a connected app take its time', () => {
        jest.useFakeTimers()
        try {
          const socket = Object.assign(new EventEmitter(), { connecting: true })
          const proxyReq = { setHeader: jest.fn(), once: jest.fn(), destroy: jest.fn(), socket }
          onProxyReq(proxyReq, { ...pageLoad, socket: {} } as unknown as Request)
          socket.emit('connect')
          jest.advanceTimersByTime(60_000)
          expect(proxyReq.destroy).not.toHaveBeenCalled()
        } finally {
          jest.useRealTimers()
        }
      })

      it('recognises that the time limit set for the app was reached', () => {
        const req = { ...pageLoad, socket: {} } as unknown as Request
        const once = jest.fn((event: string, listener: () => void) => {
          if (event === 'timeout') listener()
        })
        onProxyReq({ setHeader: jest.fn(), once }, req)
        const hangUp = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
        expect(pageFor(req, hangUp)).toContain('The device did not answer')
      })
    })

    it('error handler does not write headers if already sent', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      const on = options['on'] as Record<string, unknown>
      const errorHandler = on['error'] as (err: Error, req: Request, res: Response) => void

      const mockReq = {} as Request
      const mockRes = {
        headersSent: true,
        writeHead: jest.fn(),
        end: jest.fn(),
      } as unknown as Response

      errorHandler(new Error('timeout'), mockReq, mockRes)

      expect(mockError).toHaveBeenCalledWith(
        'Web proxy error for \"Test App\" (http://localhost:9000): timeout',
      )
      expect(mockRes.writeHead).not.toHaveBeenCalled()
      expect(mockRes.end).toHaveBeenCalledWith() // no body — avoids corrupting partial response
    })

    it('error handler destroys socket for WebSocket errors', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)

      plugin.start(oneApp(), jest.fn())

      const callArgs = mockCreateProxyMiddleware.mock.calls[0] as unknown[]
      const options = callArgs[0] as Record<string, unknown>
      const on = options['on'] as Record<string, unknown>
      const errorHandler = on['error'] as (
        err: Error,
        req: Request,
        res: { destroy: () => void },
      ) => void

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { Socket } = require('net') as typeof import('net')
      const mockSocket = new Socket()
      mockSocket.destroy = jest.fn() as typeof mockSocket.destroy

      errorHandler(new Error('ws error'), {} as Request, mockSocket)

      expect(mockError).toHaveBeenCalledWith(
        'Web proxy error for \"Test App\" (http://localhost:9000): ws error',
      )
      expect(mockSocket.destroy).toHaveBeenCalled()
    })
  })

  describe('proxyRes response handling', () => {
    type ProxyResFn = (proxyRes: IncomingMessage, req: IncomingMessage, res: unknown) => void

    function extractProxyResHandler(): ProxyResFn {
      const options = (mockCreateProxyMiddleware.mock.calls[0] as [Record<string, unknown>])[0]
      return (options['on'] as Record<string, unknown>)['proxyRes'] as ProxyResFn
    }

    interface MockRes {
      writeHead: jest.Mock
      end: jest.Mock
      on: jest.Mock
      destroy: jest.Mock
      headersSent: boolean
      writableEnded: boolean
      destroyed: boolean
    }

    async function runHtmlProxyRes(
      handler: ProxyResFn,
      html: string,
      overrides: {
        contentType?: string
        statusCode?: number
        contentEncoding?: string
        body?: Buffer
      } = {},
    ): Promise<{ body: Buffer; res: MockRes }> {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': overrides.contentType ?? 'text/html',
      }
      if (overrides.contentEncoding) headers['content-encoding'] = overrides.contentEncoding
      Object.assign(proxyResStream, {
        headers,
        statusCode: overrides.statusCode ?? 200,
      })

      let resolveEnd!: (buf: Buffer) => void
      const endPromise = new Promise<Buffer>((resolve) => {
        resolveEnd = resolve
      })

      const mockRes: MockRes = {
        writeHead: jest.fn(),
        end: jest.fn((buf: Buffer) => resolveEnd(buf)),
        on: jest.fn(),
        destroy: jest.fn(),
        headersSent: false,
        writableEnded: false,
        destroyed: false,
      }

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      proxyResStream.end(overrides.body ?? html)

      const body = await endPromise
      return { body, res: mockRes }
    }

    beforeEach(() => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
    })

    it('rewrites absolute src attributes in HTML when rewritePaths is enabled', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="/public/build/app.js"></script></body></html>',
      )

      expect(body.toString()).toContain(
        'src="/plugins/signalk-embedded-webapp-proxy/proxy/0/public/build/app.js"',
      )
    })

    it('rewrites absolute href attributes in HTML', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head><link href="/public/fonts/font.css"></head><body></body></html>',
      )

      expect(body.toString()).toContain(
        'href="/plugins/signalk-embedded-webapp-proxy/proxy/0/public/fonts/font.css"',
      )
    })

    it('rewrites absolute action attributes in HTML', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><form action="/login"></form></body></html>',
      )

      expect(body.toString()).toContain(
        'action="/plugins/signalk-embedded-webapp-proxy/proxy/0/login"',
      )
    })

    it('does not rewrite protocol-relative URLs', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="//cdn.example.com/app.js"></script></body></html>',
      )

      expect(body.toString()).toContain('src="//cdn.example.com/app.js"')
    })

    it('does not rewrite relative paths', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="public/build/app.js"></script></body></html>',
      )

      expect(body.toString()).toContain('src="public/build/app.js"')
    })

    it('does not rewrite absolute URLs with a scheme', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head><link href="https://fonts.googleapis.com/css"></head></html>',
      )

      expect(body.toString()).toContain('href="https://fonts.googleapis.com/css"')
    })

    it('still injects the path-rewriting script into <head>', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      // The injected tag carries a per-response nonce so it survives a strict
      // upstream CSP (see addCspNonce).
      expect(body.toString()).toMatch(
        /<script nonce="[^"]+" data-signalk-embedded-webapp-proxy="path-rewrite">/,
      )
    })

    it('injected script body contains no raw "</" that could prematurely terminate the script tag', async () => {
      // SECURITY: jsLiteral escapes '<' to < specifically so a JSON-
      // stringified literal embedded inside <script>…</script> cannot break
      // out. With current validated inputs no '<' is reachable, but the
      // escape is preventative — any future regression that fed an
      // attacker-controlled string through unescaped would land here.
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')
      const html = body.toString()
      const m = html.match(
        /<script[^>]*data-signalk-embedded-webapp-proxy="path-rewrite">([\s\S]*?)<\/script>/,
      )
      expect(m).not.toBeNull()
      const scriptBody = m![1]!
      // The script body itself must not contain "</" — that's the only
      // sequence the HTML tokenizer treats as a script-end-tag-open. The
      // literal substring "<" is allowed (e.g. inside regexes).
      expect(scriptBody).not.toMatch(/<\//)
    })

    it('rewrites WebSocket URLs (absolute ws:// to current host and root-relative paths)', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')
      const html = body.toString()
      const scriptMatch = html.match(
        /<script[^>]*data-signalk-embedded-webapp-proxy="path-rewrite">([\s\S]*?)<\/script>/,
      )
      expect(scriptMatch).not.toBeNull()
      const scriptBody = scriptMatch![1]!

      // Simulate the browser environment the IIFE expects.
      const created: string[] = []
      class FakeWS {
        constructor(url: string) {
          created.push(url)
        }
      }
      const sandbox = {
        window: {
          WebSocket: FakeWS,
          fetch: () => {},
          location: { protocol: 'http:', host: '192.168.100.10:3000', assign() {}, replace() {} },
          history: null,
          MutationObserver: null,
        } as Record<string, unknown>,
        XMLHttpRequest: { prototype: { open() {} } },
        Location: { prototype: {} },
        Object,
      }
      sandbox.window.WebSocket = FakeWS
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const vm = require('vm') as typeof import('vm')
      vm.createContext(sandbox)
      vm.runInContext(scriptBody, sandbox)

      const W = (sandbox.window as { WebSocket: new (u: unknown) => unknown }).WebSocket
      new W('ws://192.168.100.10:3000/plugins/signalk-onvif-camera/ws')
      new W('/api/stream')
      new W('wss://other.example.com/socket')
      new W('/plugins/signalk-embedded-webapp-proxy/proxy/0/already')
      // URL-object inputs (e.g. Portainer's `new WebSocket(new URL(path, origin))`)
      // must be coerced and rewritten the same way strings are.
      const urlLike: { href: string; toString(): string } = {
        href: 'wss://192.168.100.10:3000/api/websocket/exec?token=abc',
        toString(): string {
          return this.href
        },
      }
      new W(urlLike)

      expect(created[0]).toBe(
        'ws://192.168.100.10:3000/plugins/signalk-embedded-webapp-proxy/proxy/0/plugins/signalk-onvif-camera/ws',
      )
      expect(created[1]).toBe(
        'ws://192.168.100.10:3000/plugins/signalk-embedded-webapp-proxy/proxy/0/api/stream',
      )
      expect(created[2]).toBe('wss://other.example.com/socket')
      expect(created[3]).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/already')
      expect(created[4]).toBe(
        'ws://192.168.100.10:3000/plugins/signalk-embedded-webapp-proxy/proxy/0/api/websocket/exec?token=abc',
      )
    })

    it("does not root-escape this plugin's own prefix paths in the client script (mirrors isRootNamespace)", async () => {
      // App with a base path so T() is active (T() short-circuits when B is empty)
      plugin.start(oneApp({ url: 'http://localhost:3000/grafana', rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()
      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')
      const scriptMatch = body
        .toString()
        .match(/<script[^>]*data-signalk-embedded-webapp-proxy="path-rewrite">([\s\S]*?)<\/script>/)
      expect(scriptMatch).not.toBeNull()
      const scriptBody = scriptMatch![1]!

      const fetched: string[] = []
      const sandbox = {
        window: {
          fetch: (u: string) => {
            fetched.push(u)
            return Promise.resolve()
          },
          location: { protocol: 'http:', host: '192.168.100.10:3000', assign() {}, replace() {} },
          WebSocket: null,
          history: null,
          MutationObserver: null,
        } as Record<string, unknown>,
        XMLHttpRequest: { prototype: { open() {} } },
        Location: { prototype: {} },
        Object,
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const vm = require('vm') as typeof import('vm')
      vm.createContext(sandbox)
      vm.runInContext(scriptBody, sandbox)

      const fetch = (sandbox.window as { fetch: (u: string) => void }).fetch
      // Sibling plugin path — must NOT get /__root__ escape (mirrors isRootNamespace exclusion)
      fetch('/plugins/signalk-embedded-webapp-proxy/apps')
      // Other plugin path — must still go through __root__
      fetch('/plugins/signalk-onvif-camera/ws')
      // Normal app path — stripped of base prefix
      fetch('/grafana/api/health')

      // Plugin's own prefix: no /__root__, just proxy-prefixed
      expect(fetched[0]).not.toContain('__root__')
      expect(fetched[0]).toContain('/plugins/signalk-embedded-webapp-proxy/apps')
      // Other plugin namespace: routed via __root__
      expect(fetched[1]).toContain('/__root__/plugins/signalk-onvif-camera/ws')
      // In-base path: base stripped, proxy prefix applied
      expect(fetched[2]).not.toContain('/grafana/grafana')
    })

    it('uses appPath in the rewritten attribute prefix', async () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="/public/build/app.js"></script></body></html>',
      )

      expect(body.toString()).toContain(
        'src="/plugins/signalk-embedded-webapp-proxy/proxy/grafana/public/build/app.js"',
      )
    })

    it('rewrites root-relative Location header on redirect responses', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        location: '/login',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(headers['location']).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/login')
    })

    it('strips app base path from Location header before prepending proxy prefix', () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        location: '/grafana/login',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(headers['location']).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/grafana/login')
      expect(headers['location']).not.toContain('/grafana/grafana/')
    })

    it('does not rewrite absolute URL Location headers', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        location: 'https://external.example.com/callback',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(headers['location']).toBe('https://external.example.com/callback')
    })

    it('does not rewrite already-proxied Location headers', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        location: '/plugins/signalk-embedded-webapp-proxy/proxy/0/dashboard',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(headers['location']).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/dashboard')
    })

    it('pipes non-HTML responses without HTML rewriting', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'application/javascript' },
        statusCode: 200,
      })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(mockRes.writeHead).toHaveBeenCalledWith(200, expect.any(Object))
    })

    it('preserves upstream Content-Type when rewritePaths is false', () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/javascript; charset=utf-8' },
        statusCode: 200,
      })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(mockRes.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-type': 'text/javascript; charset=utf-8' }),
      )
    })

    it('preserves upstream Content-Type for non-HTML responses when rewritePaths is true', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'application/json' },
        statusCode: 200,
      })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(mockRes.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-type': 'application/json' }),
      )
    })

    it('preserves Content-Type header in rewritten HTML responses', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { res } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>', {
        contentType: 'text/html; charset=utf-8',
      })

      expect(res.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-type': 'text/html; charset=utf-8' }),
      )
    })

    it('does not inject rewrite script into HTML when rewritePaths is false', () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        statusCode: 200,
      })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      // Should stream directly with preserved Content-Type, not buffer/inject
      expect(mockRes.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-type': 'text/html; charset=utf-8' }),
      )
    })

    it('does not rewrite Location header when rewritePaths is false', () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        location: '/login',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(headers['location']).toBe('/login')
    })

    it('streams response when Content-Type header is missing', () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: {},
        statusCode: 200,
      })
      const mockRes = new PassThrough() as unknown as {
        writeHead: jest.Mock
        headersSent: boolean
      }
      mockRes.writeHead = jest.fn()
      Object.assign(mockRes, { headersSent: false })

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)

      expect(mockRes.writeHead).toHaveBeenCalledWith(200, expect.any(Object))
    })

    it('includes history pushState and replaceState interception in injected script', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      expect(body.toString()).toContain('pushState')
      expect(body.toString()).toContain('replaceState')
    })

    it('includes location.assign and location.replace interception in injected script', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      const scriptContent = body.toString()
      // Must patch on Location.prototype, not the window.location instance —
      // instance properties are non-writable in real browsers (see src comment).
      expect(scriptContent).toContain('LpN.assign')
      expect(scriptContent).toContain('LpN.replace')
    })

    it('does not double-prefix attributes when app url has a base path', async () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="/grafana/public/build/app.js"></script></body></html>',
      )

      const out = body.toString()
      // base path /grafana stripped before prepending proxy prefix
      expect(out).toContain(
        'src="/plugins/signalk-embedded-webapp-proxy/proxy/grafana/public/build/app.js"',
      )
      expect(out).not.toContain('/grafana/grafana/')
    })

    it('rewrites out-of-base non-root-namespace attributes without root-escape', async () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="/other/asset.js"></script></body></html>',
      )

      expect(body.toString()).toContain(
        'src="/plugins/signalk-embedded-webapp-proxy/proxy/grafana/other/asset.js"',
      )
    })

    it('strips app base path exactly (not a partial prefix match)', async () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      // /grafanaextra/... must NOT have /grafana stripped
      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head></head><body><script src="/grafanaextra/app.js"></script></body></html>',
      )

      expect(body.toString()).toContain(
        'src="/plugins/signalk-embedded-webapp-proxy/proxy/grafana/grafanaextra/app.js"',
      )
    })

    it('includes base path variable in injected script when app url has a path', async () => {
      plugin.start(
        {
          apps: [
            {
              name: 'Grafana',
              url: 'http://localhost:3000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      // The injected script should embed the base path for runtime normalisation
      expect(body.toString()).toContain('"/grafana"')
    })

    it('sets empty base path variable in injected script when app url has no path', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      // No base path — variable should be the empty string
      expect(body.toString()).toContain('B=""')
    })

    it('does not override Location.prototype.pathname getter', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      const script = body.toString()
      // pathname getter must NOT be overridden — frameworks (Angular) need the real
      // pathname to match the rewritten <base> tag for in-app link detection.
      expect(script).not.toContain('defineProperty(LP,"pathname"')
    })

    it('does not override Location.prototype.href getter', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      const script = body.toString()
      // The href getter must remain the native getter so frameworks see real URLs
      // that are consistent with the rewritten <base> tag.
      // Only the SETTER should be overridden.
      expect(script).toContain('get:hD.get')
    })

    it('includes MutationObserver to rewrite dynamic element attributes', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')

      const script = body.toString()
      // A MutationObserver rewrites href/src/action attributes on dynamically
      // added elements so frameworks see proxy-prefixed URLs matching <base>.
      expect(script).toContain('MutationObserver')
      expect(script).toContain('setAttribute')
      expect(script).toContain('childList:true')
      expect(script).toContain('attributeFilter:["href","src","action"]')
    })

    it('injects after <head>, not after <header> when both are present', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head><title>x</title></head><body><header class="hh">h</header></body></html>',
      )
      const out = body.toString()
      const headIdx = out.indexOf('<head>')
      const headerIdx = out.indexOf('<header')
      const scriptIdx = out.indexOf('data-signalk-embedded-webapp-proxy=')
      expect(scriptIdx).toBeGreaterThan(headIdx)
      expect(scriptIdx).toBeLessThan(headerIdx)
    })

    it('injects script when HTML has no <head> tag (fragment fallback)', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><body><script src="/x.js"></script></body></html>',
      )
      const out = body.toString()
      // Falls back to injecting just after <html>.
      expect(out).toContain('data-signalk-embedded-webapp-proxy="path-rewrite"')
      // Asset rewriting still applies.
      expect(out).toContain('src="/plugins/signalk-embedded-webapp-proxy/proxy/0/x.js"')
    })

    it('passes unknown Content-Encoding responses through untouched', () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html', 'content-encoding': 'zstd' },
        statusCode: 200,
      })
      const mockRes = {
        writeHead: jest.fn(),
        end: jest.fn(),
        headersSent: false,
        destroy: jest.fn(),
        on: jest.fn(),
        once: jest.fn(),
        emit: jest.fn(),
      }

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      // Headers should preserve content-encoding: we did NOT decompress, and
      // we must not strip it (the client needs it to decode the body).
      expect(mockRes.writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-encoding': 'zstd' }),
      )
    })

    // Build a res mock that can be piped into (required when the fall-through
    // path is exercised via streamThrough → proxyRes.pipe(res)).
    function makeWritableRes(): {
      res: import('stream').PassThrough & { writeHead: jest.Mock; headersSent: boolean }
      writeHead: jest.Mock
    } {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const res = new PassThrough() as import('stream').PassThrough & {
        writeHead: jest.Mock
        headersSent: boolean
      }
      res.writeHead = jest.fn()
      res.headersSent = false
      return { res, writeHead: res.writeHead }
    }

    it('rewrites Set-Cookie Path attribute to be scoped to the proxy prefix', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string | string[]> = {
        'content-type': 'application/json',
        'set-cookie': [
          'sess=abc; Path=/; HttpOnly',
          'foo=bar; Domain=upstream.example.com; Path=/api; Secure',
        ],
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      const cookies = headers['set-cookie'] as string[]
      expect(cookies[0]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/')
      expect(cookies[0]).toContain('HttpOnly')
      expect(cookies[1]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/api')
      // Domain attribute is dropped — cookie is set on the SignalK origin.
      expect(cookies[1]).not.toMatch(/Domain=/i)
    })

    it('respects quoted cookie-values when splitting attributes', async () => {
      // SECURITY: a malicious upstream could embed `;Path=/escape` inside a
      // quoted cookie-value to inject a fake Path attribute that shadows the
      // real one. The splitter must honour the quotes so the injected text
      // stays inside the value.
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string | string[]> = {
        'content-type': 'application/json',
        'set-cookie': ['data="a;Path=/escape;b"; Path=/api; HttpOnly'],
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      const cookies = headers['set-cookie'] as string[]
      // The real Path=/api is what gets rewritten — the injected Path inside
      // the quoted value must not be promoted to an attribute.
      expect(cookies[0]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/api')
      // The injected value remains harmlessly inside the cookie-value.
      expect(cookies[0]).toContain('data="a;Path=/escape;b"')
      // And the bogus Path was not rewritten to the proxy prefix.
      expect(cookies[0]).not.toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/escape')
    })

    it('rewrites a cookie Path scoped to a sibling plugin/app prefix', async () => {
      // SECURITY: an upstream that sets Path scoped to the plugin's parent
      // namespace (or a sibling app's prefix) would have the browser send
      // that cookie to other apps in the plugin. The rewriter detects any
      // path outside this app's proxy subtree and re-scopes it.
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string | string[]> = {
        'content-type': 'application/json',
        'set-cookie': [
          // Targets the parent plugin prefix
          'leak=x; Path=/plugins/signalk-embedded-webapp-proxy/',
        ],
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      const cookies = headers['set-cookie'] as string[]
      // The cookie was scoped under this app's prefix, not left at the parent
      // plugin prefix where every sibling proxied app would receive it.
      expect(cookies[0]).not.toMatch(/Path=\/plugins\/signalk-embedded-webapp-proxy\/$/)
      expect(cookies[0]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/')
    })

    it('leaves a cookie Path already scoped to this app untouched', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string | string[]> = {
        'content-type': 'application/json',
        'set-cookie': ['s=1; Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/sub'],
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      const cookies = headers['set-cookie'] as string[]
      // No double-prefixing.
      expect(cookies[0]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/sub')
      expect(cookies[0]).not.toContain('proxy/0/plugins/signalk-embedded-webapp-proxy')
    })

    it('drops duplicate Path attributes after the first', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string | string[]> = {
        'content-type': 'application/json',
        'set-cookie': ['t=1; Path=/api; Path=/escape; HttpOnly'],
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      const cookies = headers['set-cookie'] as string[]
      expect(cookies[0]).toContain('Path=/plugins/signalk-embedded-webapp-proxy/proxy/0/api')
      // The second Path was dropped — no /escape leak.
      expect(cookies[0]).not.toContain('/escape')
      expect(cookies[0]).toContain('HttpOnly')
    })

    it('nonce-patches Content-Security-Policy on HTML responses instead of deleting it', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        'content-security-policy': "default-src 'self'",
        'content-security-policy-report-only': "script-src 'self'",
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res, writeHead } = makeWritableRes()
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end('<html><head></head><body></body></html>')
      await new Promise((r) => res.on('finish', r))

      const sentHeaders = (writeHead.mock.calls[0] as [number, Record<string, string>])[1]
      const csp = sentHeaders['content-security-policy']!
      const cspRo = sentHeaders['content-security-policy-report-only']!
      // CSP is preserved (not deleted) and carries a nonce that allows the
      // injected inline script. default-src 'self' had no script-src, so an
      // explicit script-src mirroring it + the nonce is added (rather than
      // loosening default-src for every resource type).
      const nonceMatch = /'nonce-([^']+)'/.exec(csp)
      expect(nonceMatch).not.toBeNull()
      expect(csp).toContain("script-src 'self' 'nonce-")
      // report-only had an explicit script-src, so the nonce is appended to it.
      expect(cspRo).toContain("script-src 'self' 'nonce-")
      // The injected <script> tag uses the very same nonce as the CSP header.
      const body = Buffer.concat(chunks).toString()
      expect(body).toContain(
        `<script nonce="${nonceMatch![1]!}" data-signalk-embedded-webapp-proxy="path-rewrite">`,
      )
    })

    it('preserves Content-Security-Policy when rewritePaths is disabled', async () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'content-security-policy': "default-src 'self'",
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res, writeHead } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))

      expect(writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-security-policy': "default-src 'self'" }),
      )
    })

    it('preserves Content-Security-Policy on non-HTML responses even with rewritePaths enabled', async () => {
      // The injected script only lands in HTML, so a non-HTML response's CSP is
      // left untouched (no nonce needed, nothing to allow).
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'application/javascript',
        'content-security-policy': "default-src 'self'",
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res, writeHead } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end('console.log(1)')
      await new Promise((r) => res.on('finish', r))

      expect(writeHead).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ 'content-security-policy': "default-src 'self'" }),
      )
    })

    it('strips hop-by-hop headers from upstream responses', async () => {
      plugin.start(oneApp(), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        connection: 'close',
        'keep-alive': 'timeout=5',
        'proxy-authenticate': 'Basic',
        te: 'trailers',
        trailer: 'X-Foo',
        'transfer-encoding': 'chunked',
        upgrade: 'h2c',
      }
      Object.assign(proxyResStream, { headers, statusCode: 200 })
      const { res, writeHead } = makeWritableRes()
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end()
      await new Promise((r) => res.on('finish', r))
      const sent = (writeHead.mock.calls[0] as [number, Record<string, unknown>])[1]
      for (const h of [
        'connection',
        'keep-alive',
        'proxy-authenticate',
        'te',
        'trailer',
        'transfer-encoding',
        'upgrade',
      ]) {
        expect(sent).not.toHaveProperty(h)
      }
    })

    it('does not rewrite asset URLs inside <script>, <style>, <textarea>, or comments', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const html =
        '<html><head>' +
        '<style>body{background:url("/bg.png")}</style>' +
        '</head><body>' +
        '<script>var s = \'<a href="/should-not-rewrite">x</a>\';</script>' +
        '<textarea>literal href="/raw"</textarea>' +
        '<!-- href="/comment" -->' +
        '<a href="/visible">v</a>' +
        '</body></html>'
      const { body } = await runHtmlProxyRes(handler, html)
      const out = body.toString()
      // Visible link IS rewritten.
      expect(out).toContain('href="/plugins/signalk-embedded-webapp-proxy/proxy/0/visible"')
      // Substrings inside skipped regions are NOT rewritten.
      expect(out).toContain('var s = \'<a href="/should-not-rewrite">x</a>\';')
      expect(out).toContain('<textarea>literal href="/raw"</textarea>')
      expect(out).toContain('<!-- href="/comment" -->')
      expect(out).toContain('<style>body{background:url("/bg.png")}</style>')
    })

    it('still rewrites the opening-tag attributes of <script>/<style> elements', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const html =
        '<html><head><script src="/lib.js"></script>' +
        '<link href="/styles.css"></head><body></body></html>'
      const { body } = await runHtmlProxyRes(handler, html)
      const out = body.toString()
      expect(out).toContain('src="/plugins/signalk-embedded-webapp-proxy/proxy/0/lib.js"')
      expect(out).toContain('href="/plugins/signalk-embedded-webapp-proxy/proxy/0/styles.css"')
    })

    it('does not root-escape Location headers pointing to a sibling proxied app', () => {
      plugin.start(
        {
          apps: [
            {
              name: 'A',
              url: 'http://localhost:9000/grafana',
              appPath: 'grafana',
              rewritePaths: true,
            },
          ],
        },
        jest.fn(),
      )
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      const headers: Record<string, string> = {
        'content-type': 'text/html',
        // Sibling app under the same plugin — must NOT get __root__ escape.
        location: '/plugins/signalk-embedded-webapp-proxy/proxy/other/page',
      }
      Object.assign(proxyResStream, { headers, statusCode: 302 })
      const mockRes = {
        writeHead: jest.fn(),
        end: jest.fn(),
        headersSent: false,
        on: jest.fn(),
        destroy: jest.fn(),
      }
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      expect(headers['location']).not.toContain('__root__')
    })

    it('handles HTML with unclosed <script> tag by keeping remainder verbatim', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      const { body } = await runHtmlProxyRes(
        handler,
        '<html><head><script src="/app.js">var x = 1; // unclosed',
      )
      const html = body.toString()
      expect(html).toContain('src="/plugins/signalk-embedded-webapp-proxy/proxy/0/app.js"')
      expect(html).toContain('var x = 1; // unclosed')
    })

    it('returns 502 when HTML response exceeds the rewrite size cap', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html' },
        statusCode: 200,
      })

      let resolveEnd!: () => void
      const endPromise = new Promise<void>((resolve) => {
        resolveEnd = resolve
      })
      const mockRes = {
        writeHead: jest.fn(),
        end: jest.fn(() => resolveEnd()),
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        on: jest.fn(),
        destroy: jest.fn(),
      }

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      proxyResStream.write(Buffer.alloc(11 * 1024 * 1024, 65)) // 11 MiB of 'A'
      proxyResStream.end()

      await endPromise

      expect(mockRes.writeHead).toHaveBeenCalledWith(502, expect.anything())
      expect(errorBody(mockRes)).toMatchObject({ reason: 'unusable-page' })
      expect(errorBody(mockRes)['error']).toBe('Bad Gateway: response too large to rewrite')
      expect(mockError).toHaveBeenCalledWith(
        expect.stringContaining('Bad Gateway: response too large to rewrite'),
      )
    })

    it('returns 502 when gzip decompression of HTML fails', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
        statusCode: 200,
      })

      let resolveEnd!: () => void
      const endPromise = new Promise<void>((resolve) => {
        resolveEnd = resolve
      })
      const mockRes = {
        writeHead: jest.fn(),
        end: jest.fn(() => resolveEnd()),
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        on: jest.fn(),
        destroy: jest.fn(),
      }

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      proxyResStream.write(Buffer.from('this is not valid gzip data'))
      proxyResStream.end()

      await endPromise

      expect(mockRes.writeHead).toHaveBeenCalledWith(502, expect.anything())
      expect(errorBody(mockRes)).toMatchObject({ reason: 'unusable-page' })
      expect(errorBody(mockRes)['error']).toBe('Bad Gateway: decompression error')
    })

    it('returns 502 when proxyRes source stream errors during HTML decompression', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
        statusCode: 200,
      })

      let resolveEnd!: () => void
      const endPromise = new Promise<void>((resolve) => {
        resolveEnd = resolve
      })
      const mockRes = {
        writeHead: jest.fn(),
        end: jest.fn(() => resolveEnd()),
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        on: jest.fn(),
        destroy: jest.fn(),
      }

      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, mockRes)
      proxyResStream.emit('error', new Error('upstream disconnected'))

      await endPromise

      expect(mockRes.writeHead).toHaveBeenCalledWith(502, expect.anything())
      expect(errorBody(mockRes)).toMatchObject({ reason: 'unusable-page' })
      expect(errorBody(mockRes)['error']).toBe('Bad Gateway: upstream error')
    })

    it('forwards X-Forwarded-Host from the incoming Host header', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp(), jest.fn())
      const proxyReqHandler = extractProxyReqHandler()

      const mockProxyReq = { setHeader: jest.fn(), once: jest.fn() }
      proxyReqHandler(mockProxyReq, {
        socket: { remoteAddress: '10.0.0.1' },
        headers: { host: 'sk.example.com:3000' },
      })
      const calls = mockProxyReq.setHeader.mock.calls as [string, string][]
      const headerMap = Object.fromEntries(calls.map(([k, v]) => [k, v]))
      expect(headerMap['X-Forwarded-Host']).toBe('sk.example.com:3000')
    })

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const zlib = require('zlib') as typeof import('zlib')
    const HTML_DOC = '<html><head></head><body><a href="/x"></a></body></html>'

    it.each([
      ['gzip', (b: string) => zlib.gzipSync(b)],
      ['x-gzip', (b: string) => zlib.gzipSync(b)],
      ['deflate', (b: string) => zlib.deflateSync(b)],
      ['br', (b: string) => zlib.brotliCompressSync(b)],
    ])(
      'decodes %s HTML, injects the script, and strips content-encoding',
      async (enc, compress) => {
        plugin.start(oneApp({ rewritePaths: true }), jest.fn())
        const handler = extractProxyResHandler()

        const { body, res } = await runHtmlProxyRes(handler, '', {
          contentEncoding: enc,
          body: compress(HTML_DOC),
        })

        const out = body.toString()
        expect(out).toContain('data-signalk-embedded-webapp-proxy="path-rewrite"')
        expect(out).toContain('href="/plugins/signalk-embedded-webapp-proxy/proxy/0/x"')
        const sent = (res.writeHead.mock.calls[0] as [number, Record<string, string>])[1]
        expect(sent['content-encoding']).toBeUndefined()
        expect(sent['content-length']).toBe(String(body.length))
      },
    )

    it('returns 502 when a brotli body decompresses beyond the size cap', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // 11 MiB decompressed exceeds MAX_HTML_REWRITE_BYTES (10 MiB); the brotli
      // maxOutputLength cap makes the decompressor error before buffering it all.
      const big = '<html><head></head>' + 'A'.repeat(11 * 1024 * 1024)
      const { res } = await runHtmlProxyRes(handler, '', {
        contentEncoding: 'br',
        body: zlib.brotliCompressSync(big),
      })

      expect(res.writeHead).toHaveBeenCalledWith(502, expect.anything())
      expect(errorBody(res)).toMatchObject({ reason: 'unusable-page' })
    })

    it('streams through (does not rewrite) HTML declared as a non-UTF-8 charset', async () => {
      plugin.start(oneApp({ rewritePaths: true }), jest.fn())
      const handler = extractProxyResHandler()

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { PassThrough } = require('stream') as typeof import('stream')
      const proxyResStream = new PassThrough()
      Object.assign(proxyResStream, {
        headers: { 'content-type': 'text/html; charset=iso-8859-1' },
        statusCode: 200,
      })
      const res = new PassThrough() as import('stream').PassThrough & {
        writeHead: jest.Mock
        headersSent: boolean
      }
      res.writeHead = jest.fn()
      res.headersSent = false
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))

      const original = '<html><head></head><body>x</body></html>'
      handler(proxyResStream as unknown as IncomingMessage, {} as IncomingMessage, res)
      proxyResStream.end(original)
      await new Promise((r) => res.on('finish', r))

      expect(Buffer.concat(chunks).toString()).toBe(original)
      expect(mockError).toHaveBeenCalledWith(expect.stringContaining('non-UTF-8 charset'))
    })

    // Behavior tests for the injected client script: execute it in a real-ish
    // VM context and assert it actually rewrites fetch/XHR/history/location,
    // not just that the source string mentions them.
    function runInjectedScript(sandbox: Record<string, unknown>, scriptBody: string): void {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const vm = require('vm') as typeof import('vm')
      vm.createContext(sandbox)
      vm.runInContext(scriptBody, sandbox)
    }

    async function getScriptBody(appOverrides: Record<string, unknown> = {}): Promise<string> {
      plugin.start(oneApp({ rewritePaths: true, ...appOverrides }), jest.fn())
      const handler = extractProxyResHandler()
      const { body } = await runHtmlProxyRes(handler, '<html><head></head><body></body></html>')
      const m = body
        .toString()
        .match(/<script[^>]*data-signalk-embedded-webapp-proxy="path-rewrite">([\s\S]*?)<\/script>/)
      return m![1]!
    }

    it('client script rewrites XMLHttpRequest.open URLs through the proxy', async () => {
      const scriptBody = await getScriptBody()
      const opened: string[] = []
      const sandbox = {
        window: {
          fetch: () => {},
          WebSocket: null,
          history: null,
          MutationObserver: null,
          location: { protocol: 'http:', host: 'h:3000', assign() {}, replace() {} },
        } as Record<string, unknown>,
        XMLHttpRequest: {
          prototype: {
            open(_method: string, url: string) {
              opened.push(url)
            },
          },
        },
        Location: { prototype: {} },
        Object,
      }
      runInjectedScript(sandbox, scriptBody)
      const xhr = sandbox.XMLHttpRequest.prototype as { open: (m: string, u: string) => void }
      xhr.open('GET', '/api/auth')
      expect(opened[0]).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/api/auth')
    })

    describe('client script in Grafana with a path of its own', () => {
      const AT = '/plugins/signalk-embedded-webapp-proxy/proxy/0'
      type Fetch = (url: string) => Promise<InstanceType<typeof globalThis.Response>>

      /** Open a page, and get its fetch and pushState. All requests get the same answer. */
      async function openPage({
        path = '/grafana/',
        isGrafana = true,
        answer = '',
        base = `http://h:3000${AT}/`,
      } = {}): Promise<{
        fetch: Fetch
        push: (url: string) => string
      }> {
        const scriptBody = await getScriptBody({ url: `http://localhost:3001${path}` })
        let pushed = ''
        // The script changes the class, which other tests use as well.
        class PageResponse extends Response {}
        const window: Record<string, unknown> = {
          Response: PageResponse,
          fetch: (url: string) => {
            const response = new PageResponse(answer)
            Object.defineProperty(response, 'url', { value: new URL(url, base).href })
            return Promise.resolve(response)
          },
          WebSocket: null,
          MutationObserver: null,
          history: {
            pushState: (_state: unknown, _title: string, url: string) => (pushed = url),
            replaceState() {},
          },
          location: { protocol: 'http:', host: 'h:3000', origin: 'http://h:3000' },
        }
        const XMLHttpRequest = { prototype: { open() {} } }
        const sandbox = { window, location: window.location, document: { baseURI: base } }
        runInjectedScript({ ...sandbox, XMLHttpRequest, Location: { prototype: {} } }, scriptBody)
        // Grafana sets this after the injected script has run.
        if (isGrafana) window.grafanaBootData = {}
        return {
          fetch: window.fetch as Fetch,
          push: (url) => {
            ;(window.history as History).pushState(null, '', url)
            return pushed
          },
        }
      }

      it.each([
        ['/api/search?query=', [{ url: '/grafana/d/a', folderUrl: '/grafana/dashboards/f/b' }]],
        ['/api/dashboards/uid/a', { meta: { url: '/grafana/d/a' } }],
        ['/api/dashboards/home', { redirectUri: '/grafana/d/a' }],
        ['/apis/dashboard.grafana.app/v2/x/dashboards/a/dto', { access: { url: '/grafana/d/a' } }],
        ['/api/folders/b', { url: '/grafana/dashboards/f/b', parents: [{ url: '/grafana/x' }] }],
        ['/grafana/api/playlists/1/dashboards', [{ url: '/grafana/d/a' }]],
        ['/login', { redirectUrl: '/grafana/' }],
      ])('gives the addresses in the answer of %s the prefix of the proxy', async (url, sent) => {
        const { fetch } = await openPage({ answer: JSON.stringify(sent) })
        const expected = JSON.stringify(sent).replaceAll('"/grafana/', `"${AT}/`)

        expect(await (await fetch(url)).text()).toBe(expected)
        expect(await (await fetch(url)).json()).toEqual(JSON.parse(expected))
      })

      it('does the same when another server shows the page', async () => {
        const outer = `http://h:3000/plugins/signalk-embedded-webapp-proxy/proxy/3${AT}/`
        const { fetch } = await openPage({ answer: '[{"url":"/grafana/d/a"}]', base: outer })
        expect(await (await fetch('api/search')).json()).toEqual([{ url: `${AT}/d/a` }])
      })

      it('leaves the contents of a dashboard as they are stored', async () => {
        const contents = { links: [{ url: '/grafana/d/b' }], meta: { url: '/grafana/d/b' } }
        const sent = {
          dashboard: contents,
          spec: contents,
          meta: { slug: '/grafana/x' },
          url: '/d',
        }
        const { fetch } = await openPage({ answer: JSON.stringify(sent) })

        expect(await (await fetch('/api/dashboards/uid/a')).json()).toEqual(sent)
      })

      it('reads an answer only once, so that all other values stay exactly the same', async () => {
        const answer = '{"meta":{"url":"/grafana/d/a"},"dashboard":{"values":[-0,1e999]}}'
        const { fetch } = await openPage({ answer })
        const read = (await (await fetch('/api/dashboards/uid/a')).json()) as unknown

        expect(read).toEqual({ meta: { url: `${AT}/d/a` }, dashboard: { values: [-0, Infinity] } })
      })

      it.each([
        ['data', '/api/ds/query', '{"url":"/grafana/d/a"}'],
        ['data of a plugin', '/api/plugins/a/resources/search', '{"url":"/grafana/d/a"}'],
        ['an answer of another server', `http://b${AT}/api/search`, '{"url":"/grafana/d/a"}'],
        ['an answer without addresses', '/api/search', '[ {"title": "/grafana/d/a"} ]'],
        ['an answer that is no JSON', '/api/search', 'see "/grafana/d/a"'],
      ])('leaves %s as it is', async (_name, url, answer) => {
        const { fetch } = await openPage({ answer })
        expect(await (await fetch(url)).text()).toBe(answer)
      })

      it.each([
        ['/grafana/', '/grafana/d/a/b?c=1', '/d/a/b?c=1'],
        ['/grafana/', '/grafana/dashboards', '/dashboards'],
        ['/grafana/', '/grafana/img/a.png', '/grafana/img/a.png'],
        ['/grafana/', '/d/a', '/d/a'],
        ['/tools/grafana/', '/tools/grafana/d/a', '/d/a'],
        ['/grafana/', '/d/grafana/d/a', '/d/grafana/d/a'],
        // Here, the first part is also a page of Grafana.
        ['/d/', '/d/alerting/a', '/d/alerting/a'],
        ['/api/', '/api/dashboards/uid/a', '/api/dashboards/uid/a'],
        ['/dashboards/', '/dashboards/f/b', '/dashboards/f/b'],
      ])('with the path %s, takes a link to %s for %s', async (path, link, expected) => {
        const { push } = await openPage({ path })
        expect(push(AT + link)).toBe(AT + expected)
      })

      it('does the same with links that name the server', async () => {
        const { push } = await openPage()
        expect(push(`https://h:3000${AT}/grafana/d/a`)).toBe(`https://h:3000${AT}/d/a`)
        expect(push(`http://h:3000${AT}/d/a`)).toBe(`http://h:3000${AT}/d/a`)
        expect(push(`http://b${AT}/grafana/d/a`)).toBe(`http://b${AT}/grafana/d/a`)
      })

      it('changes nothing of this in other apps', async () => {
        const answer = '{"url":"/grafana/d/a"}'
        const { fetch, push } = await openPage({ isGrafana: false, answer })
        expect(push(`${AT}/grafana/d/a`)).toBe(`${AT}/grafana/d/a`)
        expect(await (await fetch('/api/search')).text()).toBe(answer)
      })
    })

    it('client script rewrites history.pushState and location.assign URLs', async () => {
      const scriptBody = await getScriptBody()
      const pushed: string[] = []
      const assigned: string[] = []
      const replaced: string[] = []
      // Mirror a real browser: assign/replace live on Location.prototype and
      // the window.location instance inherits them. The injected script patches
      // the prototype (the instance's own properties are non-writable in
      // browsers), so the instance must delegate to the prototype here.
      const locationProto = {
        assign(u: string) {
          assigned.push(u)
        },
        replace(u: string) {
          replaced.push(u)
        },
      }
      const locationInstance = Object.create(locationProto) as Record<string, unknown>
      locationInstance['protocol'] = 'http:'
      locationInstance['host'] = 'h:3000'
      const sandbox = {
        window: {
          fetch: () => {},
          WebSocket: null,
          MutationObserver: null,
          history: {
            pushState(_s: unknown, _t: string, u: string) {
              pushed.push(u)
            },
            replaceState() {},
          },
          location: locationInstance,
        } as Record<string, unknown>,
        XMLHttpRequest: { prototype: { open() {} } },
        Location: { prototype: locationProto },
        Object,
      }
      runInjectedScript(sandbox, scriptBody)
      const win = sandbox.window as {
        history: { pushState: (s: unknown, t: string, u: string) => void }
        location: { assign: (u: string) => void; replace: (u: string) => void }
      }
      win.history.pushState({}, '', '/dashboard')
      win.location.assign('/login')
      win.location.replace('/logout')
      expect(pushed[0]).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/dashboard')
      expect(assigned[0]).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/login')
      expect(replaced[0]).toBe('/plugins/signalk-embedded-webapp-proxy/proxy/0/logout')
    })
  })

  describe('appId resolution edge cases', () => {
    let mockRouter: IRouter
    let registeredHandlers: Map<string, MiddlewareFn>
    beforeEach(() => {
      registeredHandlers = new Map()
      mockRouter = {
        use: jest.fn((path: string, handler: MiddlewareFn) => {
          registeredHandlers.set(path, handler)
          return mockRouter
        }),
        get: jest.fn(() => mockRouter),
      } as unknown as IRouter
    })

    it('returns 404 for non-canonical numeric appId (leading zero)', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(oneApp(), jest.fn())
      plugin.registerWithRouter!(mockRouter)
      const handler = registeredHandlers.get('/proxy/:appId')!

      const mockReq = { params: { appId: '00' } } as unknown as Request
      const mockRes = mockErrorResponse()
      handler(mockReq, mockRes, jest.fn())
      expect(mockRes.writeHead).toHaveBeenCalledWith(404, expect.anything())
    })

    it('blocks Azure cloud metadata host', () => {
      plugin.start({ apps: [{ name: 'X', url: 'http://168.63.129.16/' }] }, jest.fn())
      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('blocks Alibaba cloud metadata host', () => {
      plugin.start({ apps: [{ name: 'X', url: 'http://100.100.100.200/' }] }, jest.fn())
      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('blocks Oracle cloud metadata host', () => {
      plugin.start({ apps: [{ name: 'X', url: 'http://192.0.0.192/' }] }, jest.fn())
      expect(mockCreateProxyMiddleware).not.toHaveBeenCalled()
    })

    it('normalises configured appPath to lowercase in /apps response', () => {
      mockCreateProxyMiddleware.mockReturnValue(jest.fn() as unknown as MockProxyMiddleware)
      plugin.start(
        { apps: [{ name: 'P', url: 'http://localhost:9000', appPath: 'Portainer' }] },
        jest.fn(),
      )
      const getHandlers = new Map<string, (req: Request, res: Response) => void>()
      const router = {
        use: jest.fn(() => router),
        get: jest.fn((p: string, h: (req: Request, res: Response) => void) => {
          getHandlers.set(p, h)
          return router
        }),
      } as unknown as IRouter
      plugin.registerWithRouter!(router)
      const h = getHandlers.get('/apps')!
      const mockRes = { json: jest.fn() } as unknown as Response
      h({} as Request, mockRes)
      expect(listedApps(mockRes)).toEqual([{ index: 0, name: 'P', appPath: 'portainer' }])
    })
  })
})

describe('pure helpers (direct unit tests)', () => {
  const PREFIX = '/plugins/signalk-embedded-webapp-proxy/proxy/0'

  describe('computeProxiedSuffix', () => {
    it('returns the URL unchanged when the app base is root', () => {
      expect(H.computeProxiedSuffix('/api/x', '/')).toBe('/api/x')
      // Root-namespace paths are NOT escaped for a root-base app (no root proxy
      // exists), so /__root__ must never appear.
      expect(H.computeProxiedSuffix('/signalk/x', '/')).toBe('/signalk/x')
    })

    it('strips the app base path when the URL is inside it', () => {
      expect(H.computeProxiedSuffix('/grafana/d/board', '/grafana')).toBe('/d/board')
    })

    it('maps a URL equal to the base path to "/" (regression: missing trailing slash)', () => {
      expect(H.computeProxiedSuffix('/grafana', '/grafana')).toBe('/')
    })

    it('root-escapes SignalK namespaces that fall outside a non-root base', () => {
      expect(H.computeProxiedSuffix('/signalk/v1', '/grafana')).toBe('/__root__/signalk/v1')
      expect(H.computeProxiedSuffix('/plugins/foo/ws', '/grafana')).toBe('/__root__/plugins/foo/ws')
    })

    it('passes non-namespace out-of-base URLs through unchanged', () => {
      expect(H.computeProxiedSuffix('/api/frontend', '/grafana')).toBe('/api/frontend')
    })
  })

  describe('resolveAppIndex', () => {
    const apps = [{ appPath: 'portainer' }, null, { appPath: '' }] as unknown[]

    it('resolves an in-range numeric index to itself', () => {
      expect(H.resolveAppIndex('0', apps)).toBe(0)
      expect(H.resolveAppIndex('2', apps)).toBe(2)
    })

    it('returns -1 for an out-of-range numeric index (internal bounds check)', () => {
      expect(H.resolveAppIndex('3', apps)).toBe(-1)
      expect(H.resolveAppIndex('999', apps)).toBe(-1)
    })

    it('returns -1 for a null placeholder slot', () => {
      expect(H.resolveAppIndex('1', apps)).toBe(-1)
    })

    it('rejects non-canonical numeric forms', () => {
      expect(H.resolveAppIndex('00', apps)).toBe(-1)
      expect(H.resolveAppIndex('01', apps)).toBe(-1)
    })

    it('resolves appPath case-insensitively and skips null slots', () => {
      expect(H.resolveAppIndex('Portainer', apps)).toBe(0)
      expect(H.resolveAppIndex('nope', apps)).toBe(-1)
    })
  })

  describe('addCspNonce', () => {
    const N = 'abc123=='

    it('appends the nonce to an existing strict script-src', () => {
      expect(H.addCspNonce("script-src 'self'", N)).toBe(`script-src 'self' 'nonce-${N}'`)
    })

    it('adds a script-src mirroring default-src when script-src is absent', () => {
      expect(H.addCspNonce("default-src 'self'", N)).toBe(
        `default-src 'self'; script-src 'self' 'nonce-${N}'`,
      )
    })

    it("leaves an 'unsafe-inline' script-src untouched (adding a nonce would disable it)", () => {
      const csp = "script-src 'self' 'unsafe-inline'"
      expect(H.addCspNonce(csp, N)).toBe(csp)
    })

    it("still adds a nonce when 'unsafe-inline' coexists with a nonce/strict-dynamic", () => {
      expect(H.addCspNonce("script-src 'unsafe-inline' 'strict-dynamic'", N)).toContain(
        `'nonce-${N}'`,
      )
    })

    it('does nothing when neither script-src nor default-src is present', () => {
      expect(H.addCspNonce("img-src 'self'", N)).toBe("img-src 'self'")
    })

    it('targets script-src-elem as well', () => {
      expect(H.addCspNonce("script-src-elem 'self'", N)).toBe(`script-src-elem 'self' 'nonce-${N}'`)
    })

    it('patches both script-src and script-src-elem regardless of directive order', () => {
      // script-src-elem governs inline <script> elements when present, so both
      // must carry the nonce — patching only the last-seen one would block the
      // injected script depending on header order.
      expect(H.addCspNonce("script-src 'self'; script-src-elem 'self'", N)).toBe(
        `script-src 'self' 'nonce-${N}'; script-src-elem 'self' 'nonce-${N}'`,
      )
      expect(H.addCspNonce("script-src-elem 'self'; script-src 'self'", N)).toBe(
        `script-src-elem 'self' 'nonce-${N}'; script-src 'self' 'nonce-${N}'`,
      )
    })

    it('does not fall back to default-src when a script directive is present', () => {
      // script-src-elem present → governs scripts; default-src is left alone and
      // no extra script-src is appended.
      expect(H.addCspNonce("default-src 'self'; script-src-elem 'self'", N)).toBe(
        `default-src 'self'; script-src-elem 'self' 'nonce-${N}'`,
      )
    })
  })

  describe('rewriteSetCookie', () => {
    it('lets a cookie for a path above the app cover the whole app', () => {
      for (const path of ['/a', '/a/', '/a/b', '/a/b/', '/']) {
        expect(H.rewriteSetCookie([`s=1; Path=${path}`], PREFIX, '/a/b')).toEqual([
          `s=1; Path=${PREFIX}/`,
        ])
      }
      expect(H.rewriteSetCookie(['s=1; Path=/a/bc'], PREFIX, '/a/b')).toEqual([
        `s=1; Path=${PREFIX}/a/bc`,
      ])
    })

    it('keeps Path=/ for __Host- prefixed cookies so the browser does not reject them', () => {
      const out = H.rewriteSetCookie(['__Host-sess=x; Path=/; Secure; HttpOnly'], PREFIX, '/')
      expect(out[0]).toContain('Path=/')
      expect(out[0]).not.toContain(`Path=${PREFIX}`)
      expect(out[0]).toContain('Secure')
      expect(out[0]).toContain('HttpOnly')
    })

    it('still rewrites Path for ordinary cookies', () => {
      const out = H.rewriteSetCookie(['sess=x; Path=/', '__Secure-a=b; Path=/api'], PREFIX, '/')
      expect(out[0]).toContain(`Path=${PREFIX}/`)
      // __Secure- has no Path constraint, so it is rewritten like any cookie.
      expect(out[1]).toContain(`Path=${PREFIX}/api`)
    })

    it('leaves a non-root-relative Path value untouched', () => {
      const out = H.rewriteSetCookie(['sess=x; Path=relativepath'], PREFIX, '/')
      expect(out[0]).toContain('Path=relativepath')
    })
  })

  describe('rewriteHtmlAttributes', () => {
    it('rewrites unquoted absolute-path attribute values', () => {
      const out = H.rewriteHtmlAttributes('<a href=/login>x</a>', PREFIX, '/')
      expect(out).toBe(`<a href=${PREFIX}/login>x</a>`)
    })

    it('rewrites each absolute URL inside srcset, preserving descriptors', () => {
      const out = H.rewriteHtmlAttributes('<img srcset="/a.png 1x, /b.png 2x">', PREFIX, '/')
      expect(out).toContain(`${PREFIX}/a.png 1x`)
      expect(out).toContain(`${PREFIX}/b.png 2x`)
    })

    it('rewrites <base href> via the href attribute rule', () => {
      const out = H.rewriteHtmlAttributes('<base href="/grafana/">', PREFIX, '/grafana')
      expect(out).toBe(`<base href="${PREFIX}/">`)
    })

    it('preserves protocol-relative and already-proxied values', () => {
      const out = H.rewriteHtmlAttributes(
        `<img src="//cdn/x.png"><img src="${PREFIX}/y.png">`,
        PREFIX,
        '/',
      )
      expect(out).toBe(`<img src="//cdn/x.png"><img src="${PREFIX}/y.png">`)
    })
  })

  describe('rewriteEmbeddedBasePath', () => {
    it("rewrites Grafana's appSubUrl to the proxy prefix so hard navigations stay proxied", () => {
      // Grafana does `location.href = appSubUrl + "/"` after login; location is
      // [LegacyUnforgeable] so this must be fixed in the body, not by the script.
      const out = H.rewriteEmbeddedBasePath(
        '<script>window.grafanaBootData={settings:{"appSubUrl":"/grafana","x":1}}</script>',
        PREFIX,
        '/grafana/',
      )
      expect(out).toContain(`"appSubUrl":"${PREFIX}"`)
      expect(out).not.toContain('"appSubUrl":"/grafana"')
    })

    it('handles whitespace around the colon', () => {
      const out = H.rewriteEmbeddedBasePath('{"appSubUrl" : "/grafana"}', PREFIX, '/grafana')
      expect(out).toBe(`{"appSubUrl" : "${PREFIX}"}`)
    })

    it('rewrites an empty appSubUrl (app served at root) to the proxy prefix', () => {
      const out = H.rewriteEmbeddedBasePath('{"appSubUrl":""}', PREFIX, '/')
      expect(out).toBe(`{"appSubUrl":"${PREFIX}"}`)
    })

    it('leaves bodies without the token untouched', () => {
      const html = '<html><body>no bootstrap here /grafana stays</body></html>'
      expect(H.rewriteEmbeddedBasePath(html, PREFIX, '/grafana')).toBe(html)
    })

    it('gives the addresses in the data of Grafana the same prefix', () => {
      // Grafana removes appSubUrl from them, and puts it in front of the rest.
      const page = (path: string): string => {
        const menu = [{ url: `${path}/dashboards`, children: [{ url: `${path}?a=1` }] }]
        const settings = { appSubUrl: path, appUrl: 'http://boat/grafana/' }
        const others = [{ url: '/grafana2/x' }, { url: '/d/x' }, { title: '/grafana/x' }]
        return `window.grafanaBootData = {
          user: ${JSON.stringify({ name: 'a "}" b', others })},
          settings: ${JSON.stringify(settings)}, navTree: ${JSON.stringify(menu)}
        };`
      }
      expect(H.rewriteEmbeddedBasePath(page('/grafana'), PREFIX, '/grafana/')).toBe(page(PREFIX))
    })

    it.each([
      ['a very long text', 'x'.repeat(9_000_000)],
      ['very many escapes', '\\n'.repeat(4_500_000)],
    ])('copes with %s in the data of Grafana', (_name, text) => {
      const page = (path: string): string =>
        `grafanaBootData = {"text":"${text}","url":"${path}/a","appSubUrl":"${path}"};`
      expect(H.rewriteEmbeddedBasePath(page('/grafana'), PREFIX, '/grafana') === page(PREFIX)).toBe(
        true,
      )
    })

    it('leaves the data of Grafana alone when it has no end', () => {
      const html = 'grafanaBootData = {"text":"}","url":"/grafana/a"'
      expect(H.rewriteEmbeddedBasePath(html, PREFIX, '/grafana')).toBe(html)
    })

    it('leaves everything else in a page of Grafana alone', () => {
      const other = 'x={"url":"/grafana/a"};'
      const page = (path: string): string =>
        `<script>${other} grafanaBootData = {"appSubUrl":"${path}"}; ${other}</script>${other}`
      expect(H.rewriteEmbeddedBasePath(page('/grafana'), PREFIX, '/grafana')).toBe(page(PREFIX))
    })

    it.each([
      ['of other apps', '{"url":"/tools/a"}', '/tools', '{"url":"/tools/a"}'],
      [
        'of Grafana without a path of its own',
        '{"appSubUrl":"","url":"/d/a"}',
        '/',
        `{"appSubUrl":"${PREFIX}","url":"/d/a"}`,
      ],
    ])('leaves the addresses in the data %s untouched', (_name, html, base, expected) => {
      expect(H.rewriteEmbeddedBasePath(html, PREFIX, base)).toBe(expected)
    })
  })

  describe('resolveRootEscape', () => {
    const pair = { main: 'MAIN', root: 'ROOT' }

    it('strips the marker and selects the root proxy for an escaped path', () => {
      expect(H.resolveRootEscape('/__root__/signalk/x', pair)).toEqual({
        path: '/signalk/x',
        proxy: 'ROOT',
      })
    })

    it('maps a bare /__root__ to "/"', () => {
      expect(H.resolveRootEscape('/__root__', pair)).toEqual({ path: '/', proxy: 'ROOT' })
    })

    it('selects the main proxy for a normal path', () => {
      expect(H.resolveRootEscape('/api/x', pair)).toEqual({ path: '/api/x', proxy: 'MAIN' })
    })

    it('returns an undefined proxy when a root escape is requested but no root proxy exists', () => {
      expect(H.resolveRootEscape('/__root__/x', { main: 'MAIN' })).toEqual({
        path: '/x',
        proxy: undefined,
      })
    })
  })

  describe('isValidHost / normalizeHost', () => {
    it('blocks cloud-metadata hosts and their variants', () => {
      expect(H.isValidHost('169.254.169.254')).toBe(false)
      expect(H.isValidHost('METADATA.GOOGLE.INTERNAL')).toBe(false)
      expect(H.isValidHost('metadata.google.internal.')).toBe(false)
    })

    it('allows ordinary internal hosts', () => {
      expect(H.isValidHost('127.0.0.1')).toBe(true)
      expect(H.isValidHost('192.168.1.10')).toBe(true)
    })
  })
})
