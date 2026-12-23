import { createHash } from 'crypto'
import type { Plugin, ServerAPI } from '@signalk/server-api'
import express from 'express'
import * as http from 'http'
import type { AddressInfo } from 'net'
import * as inspecting from '../src/inspect'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pluginFactory = require('../src/index') as (app: ServerAPI) => Plugin

const PLUGIN = '/plugins/signalk-embedded-webapp-proxy'

/** The plugin's routes on a real HTTP server, with a real app behind them. */
describe('routes', () => {
  const logged = jest.fn()
  const servers: http.Server[] = []
  let plugin: Plugin
  let base: string
  let appUrl: string
  let iconRequests: number

  const listen = async (handler: http.RequestListener): Promise<string> => {
    const server = http.createServer(handler)
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${base}${PLUGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return response.json()
  }

  /** What tells this server apart from others. */
  const serverKey = (): string =>
    createHash('sha256').update(new URL(base).host).digest('hex').slice(0, 8)

  const readApps = async (): Promise<Record<string, unknown>[]> =>
    (await fetch(`${base}${PLUGIN}/apps`)).json() as Promise<Record<string, unknown>[]>

  beforeAll(async () => {
    appUrl = await listen((req, res) => {
      if (req.url === '/icon.svg') {
        iconRequests++
        res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg/>')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<title>Grafana</title><link rel="icon" href="/icon.svg">')
    })
    plugin = pluginFactory({ error: logged, server: new http.Server() } as unknown as ServerAPI)
    const router = express.Router()
    plugin.registerWithRouter!(router)
    const signalK = express()
    signalK.use(express.json())
    signalK.use(PLUGIN, router)
    base = await listen(signalK)
  })

  beforeEach(() => {
    iconRequests = 0
    logged.mockClear()
  })
  afterEach(() => void plugin.stop())
  afterAll(() => {
    for (const server of servers) server.close()
  })

  const start = (...apps: object[]): void => void plugin.start({ apps }, jest.fn())

  it('works out the settings of an app from its address', async () => {
    await expect(post('/inspect', { address: appUrl })).resolves.toMatchObject({
      ok: true,
      app: { name: 'Grafana', url: `${appUrl}/` },
    })
  })

  it.each([
    {},
    { address: 5 },
    { address: 'http://169.254.169.254/' },
    { address: 'a'.repeat(3000) },
  ])('refuses what is not the address of an app', async (body) => {
    await expect(post('/inspect', body)).resolves.toEqual({ ok: false, reason: 'invalid' })
  })

  it('accepts the path of a webapp of this server', async () => {
    await expect(post('/inspect', { address: ' /@signalk/freeboard-sk/ ' })).resolves.toEqual({
      ok: true,
      app: {
        name: 'freeboard-sk',
        url: '/@signalk/freeboard-sk/',
        allowSelfSigned: false,
        rewritePaths: false,
      },
    })
    for (const address of ['//evil.example/', '/.//evil.example/', `${PLUGIN}/proxy/0/`]) {
      await expect(post('/inspect', { address })).resolves.toEqual({ ok: false, reason: 'invalid' })
    }
  })

  it('searches this device, except for Signal K itself', async () => {
    const find = jest.spyOn(inspecting, 'findApps').mockResolvedValue([])
    await expect(post('/find', {})).resolves.toEqual([])
    expect(find).toHaveBeenCalledWith(new Set([Number(new URL(base).port)]), expect.anything())
    find.mockRestore()
  })

  it('opens the page that was chosen as the first one', async () => {
    start(
      { name: 'Engine', url: appUrl, startPage: '/d/abc/engine?kiosk#top' },
      { name: 'Grafana', url: appUrl },
      { name: 'Odd', url: appUrl, startPage: '//evil.example/../x y', appPath: 'odd' },
    )
    const apps = await readApps()
    const open = async ({ id }: Record<string, unknown>, place: string): Promise<string | null> => {
      const url = `${base}${PLUGIN}/open/${String(id)}/${place}`
      return (await fetch(url, { redirect: 'manual' })).headers.get('location')
    }
    expect(await open(apps[0]!, '0')).toBe(`${PLUGIN}/proxy/0/d/abc/engine?kiosk#top`)
    expect(await open(apps[1]!, '1')).toBe(`${PLUGIN}/proxy/1/`)
    // It stays within the app.
    expect(await open(apps[2]!, 'odd')).toBe(`${PLUGIN}/proxy/odd/x%20y`)
    expect(new Set(apps.map(({ id }) => id)).size).toBe(3)
  })

  it("serves an app's icon, asks for it once, and lets it run no scripts", async () => {
    start({ name: 'Grafana', url: appUrl })
    const [app] = await readApps()
    for (let i = 0; i < 2; i++) {
      const icon = await fetch(`${base}${String(app!['icon'])}`)
      expect(icon.headers.get('content-type')).toBe('image/svg+xml')
      expect(icon.headers.get('content-security-policy')).toContain('sandbox')
      await expect(icon.text()).resolves.toBe('<svg/>')
    }
    expect(iconRequests).toBe(1)
  })

  it('changes the icon address when another app takes the position', async () => {
    start({ name: 'A', url: 'http://127.0.0.1:1' })
    const before = (await readApps())[0]!['icon']
    start({ name: 'B', url: 'http://127.0.0.1:2' })
    expect((await readApps())[0]!['icon']).not.toBe(before)
    // The old address must not show the icon of the new app.
    start({ name: 'Grafana', url: appUrl })
    expect((await fetch(`${base}${String(before)}`)).status).toBe(404)
    expect(iconRequests).toBe(0)
  })

  it('has no icon for an unknown app or one that is not running', async () => {
    start({ name: 'A', url: 'http://127.0.0.1:1' })
    expect((await fetch(`${base}${PLUGIN}/apps/7/icon`)).status).toBe(404)
    expect((await fetch(`${base}${PLUGIN}/apps/0/icon`)).status).toBe(404)
  })

  describe('a webapp of this Signal K server', () => {
    it('is opened directly, without the proxy', async () => {
      start({
        name: 'Freeboard',
        url: '/@signalk/freeboard-sk/',
        icon: '/@signalk/freeboard-sk/i.png',
      })
      await expect(readApps()).resolves.toEqual([
        {
          index: 0,
          id: expect.any(String) as string,
          addressId: expect.any(String) as string,
          name: 'Freeboard',
          localPath: '/@signalk/freeboard-sk/',
          icon: '/@signalk/freeboard-sk/i.png',
        },
      ])
      const status = await fetch(`${base}${PLUGIN}/status`)
      await expect(status.json()).resolves.toMatchObject([{ index: 0, online: true }])
      expect(plugin.statusMessage!()).toBe('Proxying to: /@signalk/freeboard-sk/')
    })

    it('is not opened by an error page of the app that was here before', async () => {
      start({ name: 'NAS', url: 'http://127.0.0.1:1' })
      const address = `${base}${PLUGIN}/proxy/0/login`
      const headers = { accept: 'text/html', 'sec-fetch-dest': 'iframe' }
      const page = await (await fetch(address, { headers })).text()
      const asked = / data-check="([^"]*)"/.exec(page)![1]!.replaceAll('&#38;', '&')
      const check = async (question: string): Promise<unknown> =>
        (await fetch(new URL(question, address))).json()
      await expect(check(asked)).resolves.toMatchObject({ reason: 'refused' })

      start({ name: 'Freeboard', url: '/@signalk/freeboard-sk/' })
      await expect(check(asked)).resolves.toMatchObject({ reason: 'changed' })
      // A page that does not know its app.
      const proof = / data-proof="([^"]*)"/.exec(page)![1]!
      await expect(check(asked.replace(/app=\w+/, 'app='))).resolves.toEqual({
        ready: true,
        proof,
      })
      // The app that gets a check instead cannot know the proof.
      expect(asked).not.toContain(proof)
    })

    it('is found by its identity', async () => {
      start({ name: 'Freeboard', url: '/@signalk/freeboard-sk/' })
      const [{ id }] = (await readApps()) as [{ id: string }]
      const open = (id: string): Promise<globalThis.Response> =>
        fetch(`${base}${PLUGIN}/open/${id}/0`, { redirect: 'manual' })
      expect((await open(id)).headers.get('location')).toBe('/@signalk/freeboard-sk/')
      expect((await open(id)).headers.get('set-cookie')).toBeNull()
      // Nor does it get requests of pages that belong to the app before it.
      const old = {
        redirect: 'manual' as const,
        headers: { cookie: `ewp-app-${serverKey()}-0=old` },
      }
      expect((await fetch(`${base}${PLUGIN}/proxy/0/`, old)).status).toBe(409)
      expect((await open('old-id')).status).toBe(409)
    })

    it('is also reachable at its proxy address', async () => {
      start({ name: 'Freeboard', url: '/@signalk/freeboard-sk/' })
      const response = await fetch(`${base}${PLUGIN}/proxy/0/`, { redirect: 'manual' })
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/@signalk/freeboard-sk/')
      expect((await fetch(`${base}${PLUGIN}/apps/0/icon`)).status).toBe(404)
    })

    it.each([
      '//evil.example/',
      '/..//evil.example/',
      `/skServer${PLUGIN}/proxy/0/`,
      '/\\evil.example/',
      `${PLUGIN}/proxy/0/`,
      `${PLUGIN.toUpperCase()}/proxy/0/`,
    ])('cannot be "%s"', async (url) => {
      start({ name: 'X', url })
      await expect(readApps()).resolves.toEqual([])
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('Invalid path at index 0'))
    })
  })
})
