import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import AppPanel from '../src/components/AppPanel'
import type { AppEntry } from '../src/components/api'
import { suggestAppPath } from '../src/components/appPath'
import PluginConfigurationPanel from '../src/components/PluginConfigurationPanel'

const PLUGIN = '/plugins/signalk-embedded-webapp-proxy'

let options: { enabled: boolean; configuration: { apps: AppEntry[]; other?: string } }
let found: AppEntry[] | null
let inspected: unknown
/** What the server says about a path of its own. */
let missing: string | null
let failLoading: boolean
let failSaving: boolean
/** How many times the plugin still answers that it is not running. */
let restarting: number

const WEBAPPS = [
  {
    name: '@signalk/freeboard-sk',
    keywords: ['signalk-webapp'],
    signalk: { displayName: 'Freeboard-SK', appIcon: './assets/icon.png' },
  },
  { name: 'instrumentpanel', keywords: ['signalk-webapp'] },
  { name: '@signalk/server-admin-ui', keywords: ['signalk-webapp'] },
  { name: 'only-embedded', keywords: ['signalk-embeddable-webapp'] },
]

const answer = (body: unknown, status = 200): Promise<unknown> =>
  Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) })

function serve(url: string, init?: RequestInit): Promise<unknown> {
  if (init?.method === 'HEAD') return answer({}, url === missing ? 404 : 200)
  if (url === `${PLUGIN}/config` && init?.method === 'POST') {
    if (failSaving) return answer({}, 500)
    options = JSON.parse(init.body as string) as typeof options
    return answer('Saved')
  }
  switch (url) {
    case `${PLUGIN}/config`:
      return failLoading ? answer({}, 500) : answer(options)
    case `${PLUGIN}/apps`:
      if (restarting-- > 0) return answer({}, 503)
      return answer(
        // Like the plugin, which skips entries it cannot use.
        options.configuration.apps.flatMap((app, index) =>
          typeof app?.url === 'string' ? [{ ...app, index, id: app.url }] : [],
        ),
      )
    case `${PLUGIN}/find`:
      return found ? answer(found) : answer({}, 500)
    case `${PLUGIN}/inspect`:
      if (inspected === 'offline') return Promise.reject(new Error('offline'))
      if (inspected instanceof Promise) return inspected.then((result: unknown) => answer(result))
      return answer(
        typeof inspected === 'function'
          ? (inspected as (request: Record<string, unknown>) => unknown)(sent(init))
          : inspected,
      )
    case '/skServer/webapps':
      return answer(WEBAPPS)
    default:
      if (url === `${PLUGIN}/status`) {
        return answer(saved().map((app, index) => ({ index, id: app.url, online: true })))
      }
      return answer([])
  }
}

const sent = (init?: RequestInit): Record<string, unknown> =>
  JSON.parse(init?.body as string) as Record<string, unknown>
const saved = (): AppEntry[] => options.configuration.apps
const savedNames = (): (string | undefined)[] => saved().map((app) => app.name)
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve)))
const press = async (name: string | RegExp): Promise<void> => {
  fireEvent.click(button(name))
  await settle()
}
const type = (label: string | RegExp, value: string): void =>
  void fireEvent.change(screen.getByLabelText(label), { target: { value } })

async function openSetup(): Promise<void> {
  render(<AppPanel />)
  await settle()
  fireEvent.click(button(/^(Add or change apps|Add an app)$/))
  await settle()
}

beforeEach(() => {
  options = {
    enabled: true,
    configuration: {
      other: 'kept',
      apps: [
        { name: 'Grafana', appPath: 'grafana', url: 'http://127.0.0.1:3001/', custom: 1 },
        { name: 'Portainer', appPath: 'portainer', url: 'https://127.0.0.1:9443/' },
        { name: 'NAS', url: 'http://nas.local/', timeout: 1500 },
      ],
    },
  }
  found = []
  inspected = { ok: false, reason: 'refused' }
  missing = null
  failLoading = false
  failSaving = false
  restarting = 0
  window.history.replaceState(null, '', '/admin/#/e/signalk_embedded_webapp_proxy')
  window.localStorage.clear()
  global.fetch = jest.fn(serve) as unknown as typeof fetch
})

describe('the list of apps to set up', () => {
  beforeEach(openSetup)

  it('changes the order, and keeps everything else in the settings', async () => {
    for (const name of ['Move Grafana up', 'Move NAS down']) {
      expect(button(name)).toHaveAttribute('aria-disabled', 'true')
      await press(name)
    }
    expect(savedNames()).toEqual(['Grafana', 'Portainer', 'NAS'])
    await press('Move Grafana down')
    expect(savedNames()).toEqual(['Portainer', 'Grafana', 'NAS'])
    expect(saved()[1]).toHaveProperty('custom', 1)
    expect(options).toMatchObject({ enabled: true, configuration: { other: 'kept' } })
  })

  it('removes an app, and can bring it back', async () => {
    await press('Remove Portainer')
    expect(savedNames()).toEqual(['Grafana', 'NAS'])
    expect(screen.getByRole('status')).toHaveTextContent('Portainer was removed')
    await press('Undo')
    expect(savedNames()).toEqual(['Grafana', 'Portainer', 'NAS'])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('says so when a change could not be saved, and shows what is still true', async () => {
    failSaving = true
    await press('Remove Portainer')
    expect(screen.getByRole('alert')).toHaveTextContent('could not be saved')
    expect(button('Remove Portainer')).toBeInTheDocument()
  })

  it('waits for the plugin to start again after saving', async () => {
    jest.useFakeTimers()
    try {
      restarting = 2
      fireEvent.click(button('Remove Portainer'))
      await act(() => jest.advanceTimersByTimeAsync(1000))
    } finally {
      jest.useRealTimers()
    }
    await press('Back')
    expect(within(screen.getByRole('list')).getAllByRole('link')).toHaveLength(2)
  })

  it('does not overwrite what was changed on another device', async () => {
    const elsewhere = [...saved(), { name: 'InfluxDB', url: 'http://127.0.0.1:8086/' }]
    options.configuration.apps = elsewhere
    await press('Remove Portainer')
    expect(saved()).toEqual(elsewhere)
    expect(screen.getByRole('alert')).toHaveTextContent('changed on another device')
    // Now based on the new list, it works.
    await press('Remove InfluxDB')
    expect(savedNames()).toEqual(['Grafana', 'Portainer', 'NAS'])
  })

  it('does not call it a failure when only the plugin takes long to start again', async () => {
    jest.useFakeTimers()
    try {
      restarting = 100
      fireEvent.click(button('Remove Portainer'))
      await act(() => jest.advanceTimersByTimeAsync(5000))
    } finally {
      jest.useRealTimers()
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Portainer was removed')
    restarting = 0
    await press('Remove NAS')
    expect(savedNames()).toEqual(['Grafana'])
  })

  it('keeps the keyboard focus where the work is', async () => {
    const pressKey = async (name: string): Promise<void> => {
      button(name).focus()
      await press(name)
    }
    await pressKey('Move Grafana down')
    expect(button('Move Grafana down')).toHaveFocus()
    await pressKey('Move Grafana down')
    // It is the last one now. The button does nothing any more, but stays in focus.
    expect(button('Move Grafana down')).toHaveFocus()
    await pressKey('Move Grafana up')
    expect(button('Move Grafana up')).toHaveFocus()
    await pressKey('Remove Grafana')
    expect(button('Undo')).toHaveFocus()
    await pressKey('Undo')
    expect(button('Remove Grafana')).toHaveFocus()
    await pressKey('Change Grafana')
    expect(screen.getByRole('heading', { name: 'Grafana' })).toHaveFocus()
    await pressKey('Back')
    expect(screen.getByRole('heading', { name: 'Your apps' })).toHaveFocus()
    await pressKey('Back')
    expect(screen.getByRole('heading', { name: 'Apps' })).toHaveFocus()
  })

  it('leads back to the apps, which are up to date', async () => {
    await press('Remove Portainer')
    await press('Back')
    const tiles = within(screen.getByRole('list')).getAllByRole('link')
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      expect.stringContaining('Grafana'),
      expect.stringContaining('NAS'),
    ])
  })
})

it('copes with a damaged settings file, and lets the user clean it up', async () => {
  options.configuration.apps = [
    null,
    { name: 5, url: 7 },
    ...saved().slice(0, 2),
  ] as unknown as AppEntry[]
  await openSetup()
  expect(screen.getAllByText('App without a name')).toHaveLength(2)
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove App without a name' })[0]!)
  await settle()
  expect(savedNames()).toEqual([5, 'Grafana', 'Portainer'])
})

it('offers a way on when the settings cannot be loaded', async () => {
  failLoading = true
  await openSetup()
  expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded')
  expect(button('Back')).toBeInTheDocument()
  failLoading = false
  await press('Try again')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(button('Change Grafana')).toBeInTheDocument()
})

describe('adding an app', () => {
  const add = async (): Promise<void> => {
    await openSetup()
    await press('Add an app')
  }

  it('needs only its address', async () => {
    inspected = {
      ok: true,
      app: {
        name: 'Node-RED',
        url: 'http://10.0.0.5:1880/',
        allowSelfSigned: false,
        rewritePaths: true,
      },
    }
    await add()
    expect(button('Add')).toBeDisabled()
    type(/Address of the app/, '10.0.0.5:1880')
    await press('Add')
    expect(saved().at(-1)).toEqual({
      name: 'Node-RED',
      url: 'http://10.0.0.5:1880/',
      allowSelfSigned: false,
      rewritePaths: true,
      appPath: 'node-red',
    })
    expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Node-RED was added.$/)
  })

  it('says when a certificate is trusted without being verified', async () => {
    inspected = {
      ok: true,
      app: { name: 'NAS', url: 'https://10.0.0.5/', allowSelfSigned: true, rewritePaths: true },
    }
    await add()
    type(/Address of the app/, '10.0.0.5')
    await press('Add')
    expect(screen.getByRole('status')).toHaveTextContent('certificate cannot be verified')
  })

  it.each([
    // The server knows best with what the app would answer.
    ['10.0.0.5:9443/ui?a=1', 'https://10.0.0.5:9443/ui?a=1', 'https://10.0.0.5:9443/', 'ui?a=1'],
    ['10.0.0.5:1880', undefined, 'http://10.0.0.5:1880/', undefined],
    ['10.0.0.5:9443', undefined, 'https://10.0.0.5:9443/', undefined],
  ])(
    'explains why "%s" does not work, and allows to add it anyway',
    async (typed, address, url, startPage) => {
      inspected = { ok: false, reason: 'refused', address }
      await add()
      type(/Address of the app/, typed)
      await press('Add')
      expect(screen.getByRole('alert')).toHaveTextContent('no app is running at this address')
      await press('Add it anyway')
      expect(saved().at(-1)).toMatchObject({ name: '10.0.0.5', url })
      expect(saved().at(-1)!.startPage).toBe(startPage)
    },
  )

  it('does not offer to add an address that has been changed since it was checked', async () => {
    await add()
    type(/Address of the app/, '10.0.0.5')
    await press('Add')
    type(/Address of the app/, '10.0.0.6')
    expect(screen.queryByRole('button', { name: 'Add it anyway' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('lets the user decide about a certificate on the internet', async () => {
    const app = { name: 'Boat', url: 'https://b.example/', rewritePaths: true }
    inspected = ({ trust }: { trust: boolean }) =>
      trust
        ? { ok: true, app: { ...app, allowSelfSigned: true } }
        : { ok: false, reason: 'certificate', address: 'https://b.example/' }
    await add()
    type(/Address of the app/, 'b.example')
    await press('Add')
    expect(screen.queryByRole('button', { name: 'Add it anyway' })).not.toBeInTheDocument()
    await press('Trust it and add')
    expect(saved().at(-1)).toMatchObject({ ...app, allowSelfSigned: true })
  })

  it('does nothing any more after the user has gone back', async () => {
    let arrive: (result: unknown) => void = () => undefined
    inspected = new Promise((resolve) => (arrive = resolve))
    await add()
    type(/Address of the app/, '10.0.0.5')
    await press('Add')
    expect(button('Checking…')).toHaveAttribute('aria-disabled', 'true')
    await press('Checking…')
    await press('Back')
    await press('Change NAS')
    type('Name', 'Storage')
    arrive({ ok: true, app: { name: 'Late', url: 'http://10.0.0.5/' } })
    await settle()
    expect(savedNames()).toEqual(['Grafana', 'Portainer', 'NAS'])
    expect(screen.getByLabelText('Name')).toHaveValue('Storage')
  })

  it('checks that a webapp of this server exists', async () => {
    inspected = { ok: true, app: { name: 'freeboard', url: '/freeboard/' } }
    missing = '/freeboard/'
    await add()
    type(/Address of the app/, '/freeboard/')
    await press('Add')
    expect(screen.getByRole('alert')).toHaveTextContent('no page at this address')
    missing = null
    await press('Check again')
    expect(saved().at(-1)).toMatchObject({ url: '/freeboard/' })
  })

  it('does not allow to add something that is not an address', async () => {
    inspected = { ok: false, reason: 'invalid' }
    await add()
    type(/Address of the app/, 'my app')
    await press('Add')
    expect(screen.getByRole('alert')).toHaveTextContent('does not look like the address')
    expect(screen.queryByRole('button', { name: 'Add it anyway' })).not.toBeInTheDocument()
  })

  it('copes with a lost connection', async () => {
    inspected = 'offline'
    await add()
    type(/Address of the app/, '10.0.0.5')
    await press('Add')
    await press('Add it anyway')
    expect(saved().at(-1)).toMatchObject({ url: 'http://10.0.0.5/' })
    await press('Add an app')
    type(/Address of the app/, 'not an address')
    await press('Add')
    await press('Add it anyway')
    expect(screen.getByRole('alert')).toHaveTextContent('does not look like the address')
  })

  it('is not offered when the list is full', async () => {
    options.configuration.apps = Array.from({ length: 16 }, (_, i) => ({
      name: `App ${i}`,
      url: `http://127.0.0.1:${5000 + i}/`,
    }))
    await openSetup()
    expect(button('Add an app')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(/There is room for 16 apps/)).toBeInTheDocument()
  })

  it('offers the apps it finds, except those already in the list', async () => {
    found = [
      { name: 'My Grafana', url: 'http://localhost:3001/' },
      { name: 'InfluxDB', url: 'http://127.0.0.1:8086/' },
    ]
    await add()
    expect(screen.queryByRole('button', { name: 'Add My Grafana' })).not.toBeInTheDocument()
    await press('Add InfluxDB')
    expect(saved().at(-1)).toMatchObject({ name: 'InfluxDB', appPath: 'influxdb' })
  })

  it('offers the other webapps of Signal K', async () => {
    await add()
    expect(screen.queryByText(/admin-ui|only-embedded/)).not.toBeInTheDocument()
    expect(button('Add instrumentpanel')).toBeInTheDocument()
    await press('Add Freeboard-SK')
    expect(saved().at(-1)).toEqual({
      name: 'Freeboard-SK',
      url: '/@signalk/freeboard-sk/',
      icon: '/@signalk/freeboard-sk/assets/icon.png',
      appPath: 'freeboard-sk',
    })
  })

  it('still works when the search fails', async () => {
    found = null
    await add()
    expect(screen.getByText(/The search did not work/)).toBeInTheDocument()
    expect(button('Add Freeboard-SK')).toBeInTheDocument()
  })

  it('is where a new user starts', async () => {
    options.configuration.apps = []
    await openSetup()
    expect(screen.getByRole('heading', { name: 'Add an app' })).toBeInTheDocument()
    await press('Back')
    expect(screen.getByRole('heading', { name: 'Add your first app' })).toBeInTheDocument()
  })
})

it('says on its tile when a webapp of this server has been uninstalled', async () => {
  options.configuration.apps = [
    { name: 'Charts', url: '/charts/', localPath: '/charts/' },
    { name: 'Gauges', url: '/gauges/', localPath: '/gauges/' },
  ]
  missing = '/charts/'
  render(<AppPanel />)
  await settle()
  const [charts, gauges] = within(screen.getByRole('list')).getAllByRole('link')
  expect(charts).toHaveTextContent('Page not found')
  expect(gauges).toHaveTextContent('Ready')
})

it('marks the apps that cannot be used because of their settings', async () => {
  options.configuration.apps = [
    { name: 'Good', url: 'http://a/', appPath: 'same', timeout: 5 },
    { name: 'Twin', url: 'http://b/', appPath: 'Same' },
    { name: 'Odd', url: 'http://c/', appPath: 'my_app' },
    { name: 'Lost' },
    { name: 'Slow', url: 'http://d/', timeout: 'long' as unknown as number },
  ]
  await openSetup()
  const rows = screen.getAllByRole('listitem').map((row) => row.textContent)
  expect(rows[0]).not.toContain('not shown')
  expect(rows[1]).toContain('This app is not shown. Its name in links is not possible')
  expect(rows[2]).toContain('Its name in links')
  expect(rows[3]).toContain('It has no address.')
  expect(rows[4]).toContain('Its longest wait')
  await press('Change Lost')
  expect(button('Save')).toBeDisabled()
})

describe('changing an app', () => {
  const change = async (name: string): Promise<void> => {
    await openSetup()
    await press(`Change ${name}`)
  }

  it('renames it without checking its address', async () => {
    await change('Grafana')
    type('Name', 'Engine graphs')
    await press('Save')
    expect(saved()[0]).toMatchObject({ name: 'Engine graphs', appPath: 'grafana', custom: 1 })
    expect(global.fetch).not.toHaveBeenCalledWith(`${PLUGIN}/inspect`, expect.anything())
  })

  it('checks a new address and takes over what it finds', async () => {
    inspected = {
      ok: true,
      app: { name: 'ignored', url: 'https://10.0.0.5/', allowSelfSigned: true, rewritePaths: true },
    }
    await change('Grafana')
    type('Address', '10.0.0.5')
    await press('Save')
    expect(saved()[0]).toMatchObject({
      name: 'Grafana',
      url: 'https://10.0.0.5/',
      allowSelfSigned: true,
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Grafana was changed. Its certificate cannot be verified',
    )
    await press('Change Grafana')
    await press('Save')
    expect(screen.getByRole('status')).toHaveTextContent(/^Grafana was changed.$/)
  })

  it('shows and keeps the page that is opened first', async () => {
    options.configuration.apps[0]!.startPage = 'd/abc/engine?kiosk'
    await openSetup()
    expect(screen.getByText('http://127.0.0.1:3001/d/abc/engine?kiosk')).toBeInTheDocument()
    await press('Change Grafana')
    expect(screen.getByLabelText('Address')).toHaveValue('http://127.0.0.1:3001/d/abc/engine?kiosk')
    type('Name', 'Engine')
    await press('Save')
    expect(saved()[0]).toMatchObject({
      url: 'http://127.0.0.1:3001/',
      startPage: 'd/abc/engine?kiosk',
    })
    expect(global.fetch).not.toHaveBeenCalledWith(`${PLUGIN}/inspect`, expect.anything())

    inspected = { ok: true, app: { name: 'x', url: 'http://127.0.0.1:3001/' } }
    await press('Change Engine')
    type('Address', 'http://127.0.0.1:3001/')
    await press('Save')
    expect(saved()[0]).not.toHaveProperty('startPage')
  })

  it.each([
    [false, false, false], // set to off before, and that worked
    [true, false, true],
    [false, true, true], // changed together with the address
    [true, true, false],
  ])(
    'keeps the choice about links after a move (%s, changed: %s)',
    async (before, touch, after) => {
      options.configuration.apps[0]!.rewritePaths = before
      inspected = {
        ok: true,
        app: { name: 'x', url: 'http://10.0.0.5/', allowSelfSigned: false, rewritePaths: true },
      }
      await change('Grafana')
      type('Address', '10.0.0.5')
      if (touch) fireEvent.click(screen.getByLabelText(/Adjust the app/))
      await press('Save')
      expect(saved()[0]).toMatchObject({ url: 'http://10.0.0.5/', rewritePaths: after })
    },
  )

  it('trusts a certificate on the internet only when the user says so', async () => {
    inspected = ({ trust }: { trust: boolean }) =>
      trust
        ? { ok: true, app: { name: 'x', url: 'https://b.example/', allowSelfSigned: true } }
        : { ok: false, reason: 'certificate', address: 'https://b.example/' }
    await change('Grafana')
    type('Address', 'b.example')
    await press('Save')
    await press('Trust it and save')
    expect(saved()[0]).toMatchObject({ url: 'https://b.example/', allowSelfSigned: true })
  })

  it('shows at once what makes an entry of the settings file unusable', async () => {
    options.configuration.apps[0]!.appPath = 'my_app'
    options.configuration.apps[1]!.appPath = 5 as unknown as string
    await change('Grafana')
    expect(screen.getByText(/start with a letter/).closest('details')).toHaveAttribute('open')
    type(/Name in links/, 'my-app')
    expect(screen.getByLabelText(/Name in links/).closest('details')).toHaveAttribute('open')
    await press('Save')
    expect(saved()[0]).toHaveProperty('appPath', 'my-app')
    await press('Change Portainer')
    expect(screen.getByLabelText(/Name in links/)).toHaveValue('5')
  })

  it('drops the icon that belonged to the old address', async () => {
    options.configuration.apps[0]!.icon = '/old/icon.png'
    inspected = { ok: true, app: { name: 'x', url: 'http://10.0.0.5/' } }
    await change('Grafana')
    type('Name', 'Graphs')
    await press('Save')
    expect(saved()[0]).toHaveProperty('icon', '/old/icon.png')
    await press('Change Graphs')
    type('Address', '10.0.0.5')
    await press('Save')
    expect(saved()[0]).not.toHaveProperty('icon')
  })

  it('can save an address that does not answer yet', async () => {
    await change('Grafana')
    type('Address', 'http://10.0.0.9')
    await press('Save')
    expect(saved()[0]!.url).toBe('http://127.0.0.1:3001/')
    await press('Save anyway')
    expect(saved()[0]!.url).toBe('http://10.0.0.9/')
  })

  it.each([
    ['10.0.0.9:3000', 'http://10.0.0.9:3000/'],
    [':1880', 'http://127.0.0.1:1880/'],
    ['10.0.0.9:8443', 'https://10.0.0.9:8443/'],
  ])('completes the address "%s" that does not answer yet', async (typed, url) => {
    await change('Grafana')
    type('Address', typed)
    await press('Save')
    await press('Save anyway')
    expect(saved()[0]!.url).toBe(url)
  })

  it('does not save something that is not an address', async () => {
    inspected = 'offline'
    await change('Grafana')
    type('Address', 'not an address')
    await press('Save')
    await press('Save anyway')
    expect(screen.getByRole('alert')).toHaveTextContent('does not look like the address')
    expect(saved()[0]!.url).toBe('http://127.0.0.1:3001/')
  })

  it.each([
    ['https://192.168.1.5:9444/', true],
    ['https://nas.example.com/', false],
  ])('trusts a certificate only on the device it was trusted on (%s)', async (address, trusted) => {
    options.configuration.apps[2] = {
      name: 'NAS',
      url: 'https://192.168.1.5:9443',
      allowSelfSigned: true,
    }
    await change('NAS')
    type('Address', address)
    await press('Save')
    await press('Save anyway')
    expect(saved()[2]).toMatchObject({ url: address, allowSelfSigned: trusted })
  })

  it('does not save a path that leads nowhere', async () => {
    inspected = { ok: false, reason: 'invalid' }
    await change('Grafana')
    type('Address', '//somewhere')
    await press('Save')
    expect(screen.getByRole('alert')).toHaveTextContent('does not look like the address')
    expect(saved()[0]!.url).toBe('http://127.0.0.1:3001/')
  })

  it('shows the wait in seconds', async () => {
    await change('NAS')
    expect(screen.getByLabelText(/Longest wait/)).toHaveValue('1.5')
    type(/Longest wait/, '2,5')
    fireEvent.click(screen.getByLabelText(/Trust the app/))
    fireEvent.click(screen.getByLabelText(/Adjust the app/))
    await press('Save')
    expect(saved()[2]).toMatchObject({ timeout: 2500, allowSelfSigned: true, rewritePaths: true })
    expect(saved()[2]).not.toHaveProperty('appPath')
  })

  it.each([
    [/Name in links/, '1st', 'start with a letter'],
    [/Name in links/, 'Portainer', 'Another app already uses this name'],
    [/Longest wait/, 'soon', 'Type a number'],
  ])('points out a value that cannot be used', async (label, value, hint) => {
    await change('Grafana')
    type(label, value)
    expect(screen.getByText(new RegExp(hint))).toBeInTheDocument()
    expect(button('Save')).toBeDisabled()
  })
})

describe('on the plugin settings page of the server', () => {
  /** What the page does with the settings it is given. It does not say whether that worked. */
  const savePage = jest.fn((configuration: object) => {
    if (!failSaving) options = { ...options, configuration } as typeof options
  })
  beforeEach(() => void savePage.mockClear())
  const openPage = async (): Promise<void> => {
    // The page also hands over the settings, but from when it was opened.
    const props = { configuration: options.configuration, save: savePage }
    render(<PluginConfigurationPanel {...props} />)
    await settle()
  }

  it('uses the same screen and the save function of that page', async () => {
    await openPage()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    expect(document.body).toHaveFocus()
    await press('Remove NAS')
    expect(savePage).toHaveBeenCalledWith({
      other: 'kept',
      apps: [
        expect.objectContaining({ name: 'Grafana' }),
        expect.objectContaining({ name: 'Portainer' }),
      ],
    })
    expect(screen.getByRole('status')).toHaveTextContent('NAS was removed')
  })

  it('does not overwrite what was changed elsewhere since the page was opened', async () => {
    await openPage()
    const elsewhere = [...saved(), { name: 'InfluxDB', url: 'http://127.0.0.1:8086/' }]
    options.configuration = { ...options.configuration, apps: elsewhere }
    await press('Move Grafana down')
    expect(savePage).not.toHaveBeenCalled()
    expect(saved()).toEqual(elsewhere)
    expect(screen.getByRole('alert')).toHaveTextContent('changed on another device')
    expect(button('Remove InfluxDB')).toBeInTheDocument()
  })

  it('notices when the page could not save', async () => {
    await openPage()
    failSaving = true
    jest.useFakeTimers()
    try {
      fireEvent.click(button('Remove NAS'))
      await act(() => jest.advanceTimersByTimeAsync(5000))
    } finally {
      jest.useRealTimers()
    }
    expect(screen.getByRole('alert')).toHaveTextContent('could not be saved')
    expect(button('Remove NAS')).toBeInTheDocument()
  })

  it('works before anything has been saved', async () => {
    options = { enabled: true } as typeof options
    await openPage()
    expect(screen.getByRole('heading', { name: 'Add an app' })).toBeInTheDocument()
    await waitFor(() => expect(button('Add Freeboard-SK')).toBeInTheDocument())
  })
})

describe('suggestAppPath', () => {
  it.each([
    ['Node-RED : boat', 'node-red-boat'],
    ['Säätö', 'saato'],
    ['3D printer', 'd-printer'],
    ['日本', 'app'],
  ])('turns "%s" into "%s"', (name, path) => {
    expect(suggestAppPath(name, [])).toBe(path)
  })

  it('avoids names that are in use', () => {
    expect(suggestAppPath('NAS', [{ appPath: 'nas' }, { appPath: 'NAS-2' }])).toBe('nas-3')
  })
})
