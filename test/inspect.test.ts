import net, { type AddressInfo } from 'net'
import { EventEmitter } from 'events'
import http from 'http'
import https from 'https'
import {
  isOwnNetwork,
  fetchIcon,
  findApps,
  findIconUrl,
  inspectAddress,
  readTitle,
} from '../src/inspect'
import type { InspectResult } from '../src/shared/setup'

const anyHost = (): boolean => true

describe('isOwnNetwork', () => {
  it.each(['localhost', 'nas', 'nas.local', '127.0.0.1', '10.1.2.3', '172.20.0.5', '192.168.1.5'])(
    'is true for %s',
    (host) => expect(isOwnNetwork(host)).toBe(true),
  )
  it.each([
    'example.com',
    '8.8.8.8',
    '172.32.0.1',
    '192.169.1.1',
    '10.example.com',
    'local.example',
    '[2001:db8::1]',
  ])('is false for %s', (host) => expect(isOwnNetwork(host)).toBe(false))
})

describe('reading a page', () => {
  it('takes the title as the name', () => {
    expect(readTitle('<head><title>\n Tom &amp; Jerry&#39;s </title>')).toBe("Tom & Jerry's")
    expect(readTitle('<p>no title</p>')).toBe('')
  })

  const page = new URL('http://app/ui/')

  it('prefers the large icon', () => {
    const html =
      '<link rel="icon" href="small.ico"><link rel=apple-touch-icon href=/big.png><link rel="stylesheet" href="x.css">'
    expect(findIconUrl(html, page).href).toBe('http://app/big.png')
    expect(findIconUrl('<link href="i.svg" rel="shortcut icon">', page).href).toBe(
      'http://app/ui/i.svg',
    )
  })

  it('is not kept busy by a page made to be slow', () => {
    const start = Date.now()
    expect(readTitle('<title'.repeat(80_000))).toBe('')
    expect(findIconUrl('<link '.repeat(80_000), page).pathname).toBe('/favicon.ico')
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('falls back to the traditional address', () => {
    expect(findIconUrl('<link rel="mask-icon" href="m.svg">', page).href).toBe(
      'http://app/favicon.ico',
    )
  })
})

describe('with a running app', () => {
  let handler: http.RequestListener
  let port: number
  const server = http.createServer((req, res) => handler(req, res))

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => server.close())

  const inspect = (address = `127.0.0.1:${port}`): ReturnType<typeof inspectAddress> =>
    inspectAddress(address, anyHost)
  const html =
    (body: string): http.RequestListener =>
    (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    }

  it('works out all settings from the address', async () => {
    handler = html('<title>Grafana</title>')
    await expect(inspect()).resolves.toEqual({
      ok: true,
      app: {
        name: 'Grafana',
        url: `http://127.0.0.1:${port}/`,
        allowSelfSigned: false,
        rewritePaths: true,
      },
    })
  })

  it('corrects https:// for an app that speaks plain http', async () => {
    handler = html('<title>Grafana</title>')
    await expect(inspect(`https://127.0.0.1:${port}`)).resolves.toMatchObject({
      ok: true,
      app: { url: `http://127.0.0.1:${port}/` },
    })
  })

  it('reads the name from the page it is sent to, and keeps the typed address', async () => {
    handler = (req, res) => {
      if (req.url === '/login') html('<title>Log in to NAS</title>')(req, res)
      else res.writeHead(302, { location: '/login' }).end()
    }
    await expect(inspect()).resolves.toMatchObject({
      app: { name: 'Log in to NAS', url: `http://127.0.0.1:${port}/` },
    })
  })

  it('leaves an app alone that already knows its address here', async () => {
    handler = html('<base href="/plugins/signalk-embedded-webapp-proxy/proxy/grafana/">')
    await expect(inspect()).resolves.toMatchObject({ app: { rewritePaths: false } })
  })

  it('uses the host as the name of a page without a title', async () => {
    handler = (_req, res) => res.end('ok')
    await expect(inspect()).resolves.toMatchObject({ app: { name: '127.0.0.1' } })
  })

  it('reports a page that does not exist', async () => {
    handler = (_req, res) => res.writeHead(404).end()
    await expect(inspect()).resolves.toEqual({
      ok: false,
      reason: 'no-page',
      address: `http://127.0.0.1:${port}/`,
    })
  })

  it('makes the whole app available when the address of one of its pages is typed', async () => {
    const asked: (string | undefined)[] = []
    handler = (req, res) => {
      asked.push(req.url)
      html('<title>Engine - Grafana</title><script src="/public/app.js"></script>')(req, res)
    }
    await expect(inspect(`127.0.0.1:${port}/d/abc/engine?kiosk`)).resolves.toMatchObject({
      ok: true,
      app: {
        name: 'Engine - Grafana',
        url: `http://127.0.0.1:${port}/`,
        startPage: 'd/abc/engine?kiosk',
      },
    })
    expect(asked).toEqual(['/d/abc/engine?kiosk'])
  })

  it('accepts an app that answers "400 Bad Request" itself', async () => {
    handler = (_req, res) => res.writeHead(400).end()
    await expect(inspect()).resolves.toMatchObject({
      ok: true,
      app: { url: `http://127.0.0.1:${port}/` },
    })
  })

  it('does not follow a redirect to another host', async () => {
    const visited: string[] = []
    handler = (req, res) => {
      visited.push(`${req.headers.host} ${req.url}`)
      res.writeHead(302, { location: `http://localhost:${port}/elsewhere` }).end()
    }
    await expect(inspect()).resolves.toMatchObject({ ok: true, app: { name: '127.0.0.1' } })
    expect(visited).toEqual([`127.0.0.1:${port} /`])
  })

  it('stops at an endless redirect', async () => {
    let count = 0
    handler = (_req, res) => {
      count++
      res.writeHead(302, { location: '/again' }).end()
    }
    await inspect()
    expect(count).toBeLessThanOrEqual(6)
  })

  it('does not read more of a huge page than it needs', async () => {
    let sent = 0
    let timer: NodeJS.Timeout
    const closed = new Promise<void>((resolve) => {
      handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' }).write('<title>Big</title>')
        // Would go on for ever.
        timer = setInterval(() => (sent += res.write('x'.repeat(100_000)) ? 1 : 1), 1)
        res.on('close', resolve)
      }
    })
    await expect(inspect()).resolves.toMatchObject({ app: { name: 'Big' } })
    await closed
    clearInterval(timer!)
    expect(sent).toBeGreaterThan(4)
  })

  describe('icons', () => {
    const icon = (): ReturnType<typeof fetchIcon> => fetchIcon(`http://127.0.0.1:${port}/`, false)

    it('returns the icon the page names', async () => {
      handler = (req, res) => {
        if (req.url === '/i.png') res.writeHead(200, { 'content-type': 'image/png' }).end('png')
        else html('<link rel="icon" href="/i.png">')(req, res)
      }
      await expect(icon()).resolves.toEqual({ contentType: 'image/png', body: Buffer.from('png') })
    })

    it('ignores what is not an image, or too large', async () => {
      handler = html('<title>The start page, for every address</title>')
      await expect(icon()).resolves.toBeNull()
      handler = (_req, res) =>
        res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(300 * 1024))
      await expect(icon()).resolves.toBeNull()
    })

    it('is not fetched from another host', async () => {
      const asked: (string | undefined)[] = []
      handler = (req, res) => {
        asked.push(req.url)
        html(`<link rel="icon" href="http://localhost:${port}/i.png">`)(req, res)
      }
      await expect(icon()).resolves.toBeNull()
      expect(asked).toEqual(['/'])
    })

    it('has none for an app that is not running', async () => {
      await expect(fetchIcon('http://127.0.0.1:1/', false)).resolves.toBeNull()
    })
  })
})

describe('certificates that cannot be verified', () => {
  // Behaves like an app with a self-signed certificate.
  beforeEach(() => {
    jest.spyOn(https, 'get').mockImplementation(((
      _url: URL,
      options: https.RequestOptions,
      onResponse: (response: unknown) => void,
    ) => {
      const request = new EventEmitter()
      setImmediate(() => {
        if (options.rejectUnauthorized !== false) {
          request.emit('error', Object.assign(new Error(), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))
          return
        }
        const response = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          destroy: jest.fn(),
        })
        onResponse(response)
        response.emit('data', Buffer.from('<title>NAS</title>'))
        response.emit('end')
      })
      return request
    }) as unknown as typeof https.get)
  })
  afterEach(() => jest.restoreAllMocks())

  it('are trusted on the own network', async () => {
    await expect(inspectAddress('192.168.1.5:9443', anyHost)).resolves.toEqual({
      ok: true,
      app: {
        name: 'NAS',
        url: 'https://192.168.1.5:9443/',
        allowSelfSigned: true,
        rewritePaths: true,
      },
    })
  })

  it('are left to the user for any other address', async () => {
    jest.spyOn(http, 'get').mockImplementation(() => {
      throw Object.assign(new Error(), { code: 'ECONNREFUSED' })
    })
    for (const typed of ['app.example.com:9443', 'app.example.com:5001']) {
      await expect(inspectAddress(typed, anyHost)).resolves.toEqual({
        ok: false,
        reason: 'certificate',
        address: `https://${typed}/`,
      })
      await expect(inspectAddress(typed, anyHost, { trust: true })).resolves.toMatchObject({
        ok: true,
        app: { name: 'NAS', url: `https://${typed}/`, allowSelfSigned: true },
      })
    }
  })
})

describe('inspectAddress without a usable app', () => {
  it.each(['file:///etc/passwd', 'http://user:pw@host/', 'http://', ''])(
    'refuses "%s"',
    async (address) => {
      await expect(inspectAddress(address, anyHost)).resolves.toEqual({
        ok: false,
        reason: 'invalid',
      })
    },
  )

  it('refuses a blocked host', async () => {
    await expect(inspectAddress('blocked', () => false)).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  it('says why nothing answers', async () => {
    await expect(inspectAddress('127.0.0.1:1', anyHost)).resolves.toEqual({
      ok: false,
      reason: 'refused',
      address: 'http://127.0.0.1:1/',
    })
  })

  it('names the address with https for a port that is known for it', async () => {
    jest.spyOn(https, 'get').mockImplementation(() => {
      throw Object.assign(new Error(), { code: 'ETIMEDOUT' })
    })
    jest.spyOn(http, 'get').mockImplementation(() => {
      throw Object.assign(new Error(), { code: 'ETIMEDOUT' })
    })
    await expect(inspectAddress('nas:9443', anyHost)).resolves.toEqual({
      ok: false,
      reason: 'timeout',
      address: 'https://nas:9443/',
    })
    jest.restoreAllMocks()
  })

  it('does not blame https:// when nobody has typed it', async () => {
    // Like the port on which Signal K sends NMEA 0183.
    const server = net.createServer((socket) => socket.end('$GPGGA,123519\r\n'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    await expect(inspectAddress(`127.0.0.1:${port}`, anyHost)).resolves.toEqual({
      ok: false,
      reason: 'unknown',
      address: `http://127.0.0.1:${port}/`,
    })
    server.close()
  })
})

describe('findApps', () => {
  const app = (name: string, url: string): InspectResult => ({
    ok: true,
    app: { name, url, allowSelfSigned: false, rewritePaths: true },
  })
  const find = async (skipPorts: number[], answers: Record<string, InspectResult>) => {
    const asked: string[] = []
    const apps = await findApps(new Set(skipPorts), (address) => {
      asked.push(address)
      return Promise.resolve(answers[address] ?? { ok: false, reason: 'refused' })
    })
    return { asked, names: apps.map(({ name }) => name) }
  }

  it('returns what answers, and skips the port of Signal K', async () => {
    const { asked, names } = await find([3000], {
      '127.0.0.1:1880': app('Node-RED', 'http://127.0.0.1:1880/'),
      '127.0.0.1:3000': app('Signal K', 'http://127.0.0.1:3000/'),
    })
    expect(names).toEqual(['Node-RED'])
    expect(asked).not.toContain('127.0.0.1:3000')
  })

  it('counts ports that lead to another one only once, and not at all if that is Signal K', async () => {
    const { names } = await find([3443], {
      '127.0.0.1:80': app('NAS', 'https://127.0.0.1/'),
      '127.0.0.1:443': app('NAS', 'https://127.0.0.1/'),
      '127.0.0.1:3000': app('Signal K', 'https://127.0.0.1:3443/'),
    })
    expect(names).toEqual(['NAS'])
  })
})
