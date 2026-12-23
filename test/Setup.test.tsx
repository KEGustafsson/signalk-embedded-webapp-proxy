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
  if (url === `${PLUGIN}/config` && init?.method === 'POST') {
    if (failSaving) return answer({}, 500)
    options = JSON.parse(init.body as string) as typeof options
    return answer('Saved')
  }
  switch (url) {
    case `${PLUGIN}/config`:
      return answer(options)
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
      return inspected === 'offline' ? Promise.reject(new Error('offline')) : answer(inspected)
    case '/skServer/webapps':
      return answer(WEBAPPS)
    default:
      return answer([])
  }
}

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
  failSaving = false
  restarting = 0
  window.history.replaceState(null, '', '/admin/#/e/signalk_embedded_webapp_proxy')
  window.localStorage.clear()
  global.fetch = jest.fn(serve) as unknown as typeof fetch
})

describe('the list of apps to set up', () => {
  beforeEach(openSetup)

  it('changes the order, and keeps everything else in the settings', async () => {
    expect(button('Move Grafana up')).toBeDisabled()
    expect(button('Move NAS down')).toBeDisabled()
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

  it('explains why an address does not work, and allows to add it anyway', async () => {
    await add()
    type(/Address of the app/, '10.0.0.5:1880')
    await press('Add')
    expect(screen.getByRole('alert')).toHaveTextContent('no app is running at this address')
    await press('Add it anyway')
    expect(saved().at(-1)).toMatchObject({ name: '10.0.0.5', url: 'http://10.0.0.5:1880' })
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
    expect(screen.getByRole('alert')).toBeInTheDocument()
    type(/Address of the app/, 'not an address')
    await press('Add it anyway')
    expect(screen.getByRole('alert')).toHaveTextContent('does not look like the address')
  })

  it('is not offered when the list is full', async () => {
    options.configuration.apps = Array.from({ length: 16 }, (_, i) => ({
      name: `App ${i}`,
      url: `http://127.0.0.1:${5000 + i}/`,
    }))
    await openSetup()
    expect(button('Add an app')).toBeDisabled()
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
    expect(saved()[0]!.url).toBe('http://10.0.0.9')
  })

  it.each([
    ['10.0.0.9:3000', 'http://10.0.0.9:3000'],
    [':1880', 'http://127.0.0.1:1880'],
    ['1880/ui', 'http://127.0.0.1:1880/ui'],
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
    ['https://192.168.1.5:9444', true],
    ['https://nas.example.com', false],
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
  it('uses the same screen and the save function of that page', async () => {
    const save = jest.fn()
    render(<PluginConfigurationPanel configuration={options.configuration} save={save} />)
    await settle()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    await press('Remove NAS')
    expect(save).toHaveBeenCalledWith({
      other: 'kept',
      apps: [
        expect.objectContaining({ name: 'Grafana' }),
        expect.objectContaining({ name: 'Portainer' }),
      ],
    })
  })

  it('works before anything has been saved', async () => {
    render(<PluginConfigurationPanel save={jest.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Add an app' })).toBeInTheDocument()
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
