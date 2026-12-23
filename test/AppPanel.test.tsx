import React from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import '@testing-library/jest-dom'
import AppPanel from '../src/components/AppPanel'
import type { AppInfo, AppStatus } from '../src/components/api'
import { useOpenApp } from '../src/components/apps'

const PLUGIN = '/plugins/signalk-embedded-webapp-proxy'
const PAGE = '#/e/signalk_embedded_webapp_proxy'
/** The page address that shows an app, or the list. */
const addressOf = (app?: string): string => `/admin/${app ? `?app=${app}` : ''}${PAGE}`
const goTo = (address: string): void => window.history.replaceState(null, '', address)

/** An app whose way to reach it has never been changed. */
const asIs = (app: Omit<AppInfo, 'addressId'>): AppInfo => ({ addressId: app.id, ...app })

const APPS: AppInfo[] = [
  { index: 0, id: 'id0', name: 'Grafana', appPath: 'grafana' },
  { index: 1, id: 'id1', name: 'Portainer', appPath: 'portainer' },
  { index: 2, id: 'id2', name: 'Node-RED' },
  { index: 3, id: 'id3', name: 'Freeboard', appPath: 'freeboard' },
].map(asIs)

let status: AppStatus[] | null
let appsAnswer: () => Promise<unknown>

const json = (body: unknown): Promise<unknown> =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })

function serve(apps: AppInfo[]): void {
  appsAnswer = () => json(apps)
}

// Kept from before any test installs fake timers.
const realSetTimeout = setTimeout

/** Let answers arrive and React finish what they set off. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => realSetTimeout(resolve))
  })
}

async function renderPanel(apps: AppInfo[] = APPS): Promise<void> {
  serve(apps)
  render(<AppPanel />)
  await settle()
  expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
}

const tile = (name: string): HTMLElement =>
  within(screen.getByRole('list')).getByRole('link', { name: new RegExp(name) })
const tabs = (): HTMLElement => screen.getByRole('navigation', { name: 'Switch app' })
const switchTo = (name: string): void =>
  void fireEvent.click(within(tabs()).getByRole('link', { name }))
const openMenu = (app: string): void =>
  void fireEvent.click(screen.getByRole('button', { name: `More for ${app}` }))

/** The browser's Back button. */
async function goBack(steps = 1): Promise<void> {
  await act(async () => {
    const changed = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    )
    window.history.go(-steps)
    await changed
    // Let the list of apps finish its first status request.
    await new Promise((resolve) => setTimeout(resolve))
  })
}

beforeEach(() => {
  status = []
  serve(APPS)
  goTo(addressOf())
  window.localStorage.clear()
  global.fetch = jest.fn((url: string) =>
    url === `${PLUGIN}/apps`
      ? appsAnswer()
      : status
        ? json(status)
        : Promise.resolve({ ok: false, status: 503 }),
  ) as unknown as typeof fetch
})

afterEach(async () => {
  await settle()
  jest.restoreAllMocks()
})

describe('before there is anything to show', () => {
  it('says that it is loading', () => {
    appsAnswer = () => new Promise(() => undefined)
    render(<AppPanel />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
  })

  it('invites a new user to add an app', async () => {
    await renderPanel([])
    expect(screen.getByRole('heading', { name: 'Add your first app' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an app' })).toHaveAttribute(
      'href',
      '#/serverConfiguration/plugins/signalk-embedded-webapp-proxy',
    )
  })

  it('offers to try again when the server does not answer', async () => {
    appsAnswer = () => Promise.reject(new Error('Network error'))
    render(<AppPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')

    serve(APPS)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })

  it('treats a server error like no answer', async () => {
    appsAnswer = () => Promise.resolve({ ok: false, status: 500 })
    render(<AppPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  })

  it.each([401, 403])('asks to log in when the server answers %i', async (code) => {
    appsAnswer = () => Promise.resolve({ ok: false, status: code })
    render(<AppPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Only Signal K administrators')
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '#/login')
  })

  it('stops the request when the panel is closed', () => {
    appsAnswer = () => new Promise(() => undefined)
    const { unmount } = render(<AppPanel />)
    const { signal } = (global.fetch as jest.Mock).mock.calls[0][1] as { signal: AbortSignal }
    unmount()
    expect(signal.aborted).toBe(true)
  })
})

describe('the list of apps', () => {
  it('shows every app with its status in words', async () => {
    status = [
      { index: 0, id: 'id0', online: true },
      { index: 1, id: 'id1', online: false, reason: 'refused' },
      { index: 2, id: 'id2', online: false, reason: 'certificate' },
    ]
    await renderPanel()
    await waitFor(() => expect(tile('Grafana')).toHaveTextContent('Ready'))
    expect(tile('Portainer')).toHaveTextContent('Not running')
    expect(tile('Node-RED')).toHaveTextContent('Certificate not trusted')
    expect(tile('Freeboard')).toHaveTextContent('Checking')
  })

  it('keeps the status up to date', async () => {
    jest.useFakeTimers()
    try {
      status = [{ index: 0, id: 'id0', online: false, reason: 'refused' }]
      await renderPanel()
      await waitFor(() => expect(tile('Grafana')).toHaveTextContent('Not running'))
      status = [{ index: 0, id: 'id0', online: true }]
      await act(() => jest.advanceTimersByTimeAsync(15_000))
      expect(tile('Grafana')).toHaveTextContent('Ready')
      // While the plugin is stopped, nobody knows.
      status = null
      await act(() => jest.advanceTimersByTimeAsync(15_000))
      expect(tile('Grafana')).toHaveTextContent('Checking')
    } finally {
      jest.useRealTimers()
    }
  })

  it('does not let an old request for the status win', async () => {
    jest.useFakeTimers()
    try {
      const rounds: { resolve: (answer: unknown) => void; reject: () => void }[] = []
      const answerOthers = global.fetch
      global.fetch = jest.fn((url: string) =>
        url.endsWith('/status')
          ? new Promise((resolve, reject) => rounds.push({ resolve, reject }))
          : answerOthers(url),
      ) as unknown as typeof fetch
      await renderPanel()
      fireEvent(document, new Event('visibilitychange'))
      await settle()
      const [old, current] = rounds.slice(-2)
      const isReady = [{ index: 0, id: 'id0', online: true }]
      current!.resolve({ ok: true, status: 200, json: () => Promise.resolve(isReady) })
      await settle()
      expect(tile('Grafana')).toHaveTextContent('Ready')
      old!.reject()
      await settle()
      expect(tile('Grafana')).toHaveTextContent('Ready')

      // Over a slow connection, each answer comes after the next question.
      await act(() => jest.advanceTimersByTimeAsync(30_000))
      const [slow] = rounds.slice(-2)
      const isOff = [{ index: 0, id: 'id0', online: false, reason: 'refused' }]
      slow!.resolve({ ok: true, status: 200, json: () => Promise.resolve(isOff) })
      await settle()
      expect(tile('Grafana')).toHaveTextContent('Not running')
    } finally {
      jest.useRealTimers()
    }
  })

  it('remembers the status while an app is open', async () => {
    status = [{ index: 0, id: 'id0', online: true }]
    await renderPanel()
    await waitFor(() => expect(tile('Grafana')).toHaveTextContent('Ready'))
    fireEvent.click(tile('Grafana'))
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    expect(tile('Grafana')).toHaveTextContent('Ready')
  })

  it('shows the status of each entry, also if two lead to the same address', async () => {
    status = [
      { index: 0, id: 'same', online: true },
      { index: 1, id: 'same', online: false, reason: 'certificate' },
    ]
    await renderPanel([
      { ...APPS[0]!, id: 'same' },
      { ...APPS[1]!, id: 'same' },
    ])
    await waitFor(() => expect(tile('Grafana')).toHaveTextContent('Ready'))
    expect(tile('Portainer')).toHaveTextContent('Certificate not trusted')
  })

  it('opens an app with one tap', async () => {
    await renderPanel()
    fireEvent.click(tile('Portainer'))
    expect(screen.getByTitle('Portainer')).toHaveAttribute('src', `${PLUGIN}/open/id1/portainer`)
    expect(screen.queryByRole('heading', { name: 'Apps' })).not.toBeInTheDocument()
  })

  it('uses the position of an app that has no path of its own', async () => {
    await renderPanel()
    fireEvent.click(tile('Node-RED'))
    expect(screen.getByTitle('Node-RED')).toHaveAttribute('src', `${PLUGIN}/open/id2/2`)
  })

  it('leaves Ctrl+click to the browser, which opens a new tab', async () => {
    await renderPanel()
    expect(tile('Grafana')).toHaveAttribute('href', addressOf('grafana&appId=id0'))
    expect(fireEvent.click(tile('Grafana'), { ctrlKey: true })).toBe(true)
    expect(screen.queryByTitle('Grafana')).not.toBeInTheDocument()
  })
})

describe('when the settings are changed on another device', () => {
  const numbered = (names: string[]): AppInfo[] =>
    names.map((name, index) => asIs({ index, id: `id of ${name}`, name }))

  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())
  const wait = async (ms: number): Promise<void> => {
    await act(() => jest.advanceTimersByTimeAsync(ms))
    await settle()
  }

  it('shows the new list', async () => {
    await renderPanel(numbered(['Grafana', 'Portainer']))
    serve(numbered(['Grafana', 'InfluxDB', 'Node-RED']))
    await wait(15_000)
    expect(within(screen.getByRole('list')).getAllByRole('link')).toHaveLength(3)
    serve([])
    await wait(15_000)
    expect(screen.getByRole('heading', { name: 'Add your first app' })).toBeInTheDocument()
  })

  it('closes an open app that has traded places with another one, and says so', async () => {
    await renderPanel(numbered(['Grafana', 'Portainer']))
    fireEvent.click(tile('Portainer'))
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    fireEvent.click(tile('Grafana'))
    await wait(0)

    // The open address leads to Portainer now. It must not load by itself.
    serve(numbered(['Portainer', 'Grafana']))
    await wait(60_000)
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Grafana was closed')
    expect(window.location.href).toBe(`http://localhost${addressOf()}`)

    fireEvent.click(tile('Grafana'))
    expect(screen.getByTitle('Grafana')).toHaveAttribute('src', `${PLUGIN}/open/id of Grafana/1`)
    await wait(0)
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('explains why the only app has gone, and leaves a way out of full screen', async () => {
    await renderPanel(numbered(['Grafana']))
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    serve([])
    await wait(60_000)
    expect(screen.getByRole('heading', { name: 'Add your first app' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Grafana was closed')
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    expect(screen.queryByRole('button', { name: 'Exit full screen' })).not.toBeInTheDocument()
  })

  it('does not count a removed app among the running ones', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    switchTo('Portainer')
    switchTo('Node-RED')
    await wait(0)
    const [grafana, , nodeRed, freeboard] = APPS
    serve([grafana!, nodeRed!, freeboard!])
    await wait(60_000)
    switchTo('Freeboard')
    // Three apps are running: Portainer has made room.
    for (const name of ['Grafana', 'Node-RED', 'Freeboard']) {
      expect(screen.getByTitle(name)).toBeInTheDocument()
    }
  })

  it('ignores an older list that arrives late', async () => {
    let answerLate: (apps: AppInfo[]) => void = () => undefined
    await renderPanel(numbered(['Grafana', 'Portainer']))
    appsAnswer = () =>
      new Promise((resolve) => {
        answerLate = (apps) => void json(apps).then(resolve)
      })
    await wait(15_000)
    serve(numbered(['InfluxDB', 'Portainer']))
    await wait(15_000)
    expect(tile('InfluxDB')).toBeInTheDocument()
    answerLate(numbered(['Grafana', 'Portainer']))
    await wait(0)
    expect(tile('InfluxDB')).toBeInTheDocument()
  })

  it('keeps everything open while the plugin restarts', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    const frame = screen.getByTitle('Grafana')
    appsAnswer = () => Promise.resolve({ ok: false, status: 503 })
    await wait(60_000)
    serve(APPS)
    await wait(60_000)
    expect(screen.getByTitle('Grafana')).toBe(frame)
  })

  it('does not reload an app when another one has taken its place', async () => {
    await renderPanel(numbered(['Grafana', 'Portainer']))
    fireEvent.click(tile('Grafana'))
    await wait(0)
    const reload = jest.fn()
    const contentWindow = { location: { reload } }
    Object.defineProperty(screen.getByTitle('Grafana'), 'contentWindow', { value: contentWindow })
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')

    // The change is not known yet when the user opens the menu, nor when they choose.
    openMenu('Grafana')
    serve(numbered(['Portainer', 'Grafana']))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    await wait(0)
    expect(reload).not.toHaveBeenCalled()
    expect(setSrc).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Grafana was closed')
  })

  it('does not judge by an outdated answer when it reloads an app', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    await wait(0)
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')
    let failLate: () => void = () => undefined
    appsAnswer = () =>
      new Promise((_, reject) => (failLate = () => reject(new Error('connection lost'))))
    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    serve(APPS)
    fireEvent(document, new Event('visibilitychange'))
    await wait(0)
    failLate()
    await wait(0)
    // It would have gone back to its start page.
    expect(setSrc).not.toHaveBeenCalled()
  })

  it('does not reload the app that the user has opened meanwhile at the same place', async () => {
    const [first, second] = ['old', 'new'].map((id) =>
      asIs({
        index: 0,
        id,
        name: `The ${id} one`,
        appPath: 'tools',
      }),
    )
    const other = asIs({ index: 1, id: 'other', name: 'Other' })
    await renderPanel([first!, other])
    fireEvent.click(tile('The old one'))
    await wait(0)
    openMenu('The old one')
    let answerLate: () => void = () => undefined
    appsAnswer = () =>
      new Promise((_, reject) => (answerLate = () => reject(new Error('connection lost'))))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    serve([second!, other])
    await wait(60_000)
    fireEvent.click(tile('The new one'))
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')
    answerLate()
    await wait(0)
    expect(screen.getByTitle('The new one')).toBeInTheDocument()
    expect(setSrc).not.toHaveBeenCalled()
  })

  it('keeps an app running when only its place in the list has changed', async () => {
    await renderPanel()
    fireEvent.click(tile('Portainer'))
    const frame = screen.getByTitle('Portainer')
    const setAttribute = jest.spyOn(frame, 'setAttribute')
    const [grafana, portainer, ...others] = APPS
    serve([portainer!, grafana!, ...others].map((app, index) => ({ ...app, index })))
    await wait(60_000)
    expect(screen.getByTitle('Portainer')).toBe(frame)
    expect(setAttribute).not.toHaveBeenCalledWith('src', expect.anything())
  })

  it('does not move the frames of running apps when the order has changed', async () => {
    await renderPanel()
    fireEvent.click(tile('Portainer'))
    await wait(0)
    switchTo('Grafana')
    await wait(0)
    const [grafana, portainer, ...others] = APPS
    serve([portainer!, grafana!, ...others].map((app, index) => ({ ...app, index })))
    // A browser loads a frame again when it is moved, but jsdom does not.
    const moved: Node[] = []
    const { insertBefore, appendChild } = Node.prototype
    jest.spyOn(Node.prototype, 'insertBefore').mockImplementation(function (
      this: Node,
      node,
      next,
    ) {
      moved.push(node)
      return insertBefore.call(this, node, next)
    })
    jest.spyOn(Node.prototype, 'appendChild').mockImplementation(function (this: Node, node) {
      moved.push(node)
      return appendChild.call(this, node)
    })
    await wait(60_000)
    expect(within(tabs()).getAllByRole('link')[0]).toHaveTextContent('Portainer')
    const frames = ['Grafana', 'Portainer'].map((name) => screen.getByTitle(name))
    expect(moved.filter((node) => frames.some((frame) => node.contains(frame)))).toEqual([])
  })

  it('asks for a new login when the old one has expired, and leaves the apps alone', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    await wait(0)
    const frame = screen.getByTitle('Grafana')
    const reload = jest.fn()
    Object.defineProperty(frame, 'contentWindow', { value: { location: { reload } } })
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')
    appsAnswer = () => Promise.resolve({ ok: false, status: 401 })
    await wait(60_000)
    expect(screen.getByRole('alert')).toHaveTextContent('Your login to Signal K has expired')
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('target', '_blank')

    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    await wait(0)
    expect(reload).not.toHaveBeenCalled()
    expect(setSrc).not.toHaveBeenCalled()
    expect(screen.getByTitle('Grafana')).toBe(frame)

    // No answer at all does not mean that the login is valid again.
    appsAnswer = () => Promise.reject(new Error('offline'))
    await wait(60_000)
    expect(screen.getByRole('alert')).toBeInTheDocument()

    serve(APPS)
    fireEvent(document, new Event('visibilitychange'))
    await wait(0)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ignores an older problem that arrives late', async () => {
    const answers: (() => void)[] = []
    appsAnswer = () =>
      new Promise((resolve) => {
        const status = answers.length === 0 ? 401 : 500
        answers.push(() => resolve({ ok: false, status }))
      })
    render(<AppPanel />)
    await wait(15_000)
    answers[1]!()
    await wait(0)
    answers[0]!()
    await wait(0)
    expect(screen.getByRole('alert')).toHaveTextContent('The apps could not be loaded')
  })

  it('forgets the chosen first app when another entry cannot be told apart from it', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', ' id of Grafana')
    goTo(addressOf(`_1-${encodeURIComponent('id of Portainer')}`))
    const [grafana, portainer] = numbered(['Grafana', 'Portainer'])
    await renderPanel([grafana!, portainer!])
    expect(window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')).not.toBeNull()
    serve([grafana!, portainer!, { ...grafana!, index: 2 }])
    await wait(60_000)
    expect(window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')).toBe('?')
  })

  it('does not open another app in place of the chosen first one', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', 'portainer old-id')
    await renderPanel()
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })

  it('shows the apps by itself once the server is there', async () => {
    appsAnswer = () => Promise.reject(new Error('Network error'))
    render(<AppPanel />)
    await wait(0)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    serve(APPS)
    await wait(15_000)
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })
})

describe('what is shown first', () => {
  it('opens the only app right away', async () => {
    await renderPanel(APPS.slice(0, 1))
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
  })

  it('opens the app named in the address', async () => {
    goTo(addressOf('portainer'))
    await renderPanel()
    expect(screen.getByTitle('Portainer')).toBeInTheDocument()
  })

  it('opens a bookmarked position only if the same app is still there', async () => {
    goTo(addressOf('_2-id2'))
    await renderPanel()
    expect(screen.getByTitle('Node-RED')).toBeInTheDocument()
    cleanup()

    await renderPanel([APPS[2]!, APPS[0]!, APPS[1]!].map((app, index) => ({ ...app, index })))
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })

  it('shows the list when the address names an app that no longer exists', async () => {
    goTo(addressOf('removed'))
    await renderPanel()
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })

  it('can be any app the user chooses, until they change their mind', async () => {
    await renderPanel()
    fireEvent.click(tile('Portainer'))
    openMenu('Portainer')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    expect(window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')).toBe(
      'portainer id1',
    )

    openMenu('Portainer')
    const item = screen.getByRole('menuitemcheckbox', { name: 'Show this app first' })
    expect(item).toBeChecked()
    fireEvent.click(item)
    expect(window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')).toBeNull()
  })

  it('opens the chosen first app', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', 'portainer id1')
    await renderPanel()
    expect(screen.getByTitle('Portainer')).toBeInTheDocument()
  })

  it('opens the chosen first app also after a change of the order', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', ' id2')
    await renderPanel([APPS[2]!, APPS[0]!].map((app, index) => ({ ...app, index })))
    expect(screen.getByTitle('Node-RED')).toHaveAttribute('src', `${PLUGIN}/open/id2/0`)
  })

  it('asks again when the settings of the chosen app were changed', async () => {
    const stored = (): string | null =>
      window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')
    await renderPanel()
    fireEvent.click(tile('Node-RED'))
    openMenu('Node-RED')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    const bookmark = window.location.href
    cleanup()
    goTo(addressOf())
    const changed = APPS.map((app) => ({ ...app, id: `new-${app.id}` }))
    await renderPanel(changed)
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The app that you wanted to see first')
    expect(stored()).toBe(' id2')

    fireEvent.click(tile('Node-RED'))
    openMenu('Node-RED')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    expect(stored()).toBe(' new-id2')
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    expect(screen.queryByText(/The app that you wanted to see first/)).not.toBeInTheDocument()
    // Bookmarks of an app that has no name in links are for its place.
    cleanup()
    window.localStorage.clear()
    window.history.replaceState(null, '', bookmark)
    await renderPanel(changed)
    expect(screen.getByTitle('Node-RED')).toBeInTheDocument()
  })

  it('asks also when only one other app is left', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', 'portainer id1')
    await renderPanel(APPS.slice(0, 1))
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The app that you wanted to see first')
    fireEvent.click(screen.getByRole('button', { name: 'Do not show an app first' }))
    cleanup()
    await renderPanel(APPS.slice(0, 1))
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
  })

  it('does not ask again when the user wants no app first', async () => {
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', 'portainer old-id')
    await renderPanel()
    const button = screen.getByRole('button', { name: 'Do not show an app first' })
    button.focus()
    fireEvent.click(button)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Apps' })).toHaveFocus()
    expect(window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')).toBeNull()
  })

  it('closes a running app when the way to reach it is changed', async () => {
    await renderPanel()
    fireEvent.click(tile('Node-RED'))
    await settle()
    serve(APPS.map((app) => ({ ...app, id: `new-${app.id}` })))
    fireEvent(document, new Event('visibilitychange'))
    await settle()
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Node-RED was closed')
  })

  it('tells entries with the same address but other settings apart', async () => {
    const twin = { ...APPS[2]!, index: 3, id: 'id2-rewritten', name: 'Twin' }
    const stored = (): string | null =>
      window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')
    await renderPanel([APPS[2]!, twin])
    fireEvent.click(tile('Twin'))
    openMenu('Twin')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    cleanup()
    goTo(addressOf())
    await renderPanel([APPS[2]!, twin])
    expect(screen.getByTitle('Twin')).toBeInTheDocument()
    cleanup()

    // Not when the chosen one is gone, whether it was removed or changed. The
    // other one must not take its place.
    for (const list of [APPS.slice(1), [APPS[2]!, { ...twin, id: 'id2-changed' }]]) {
      goTo(addressOf())
      await renderPanel(list)
      expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
      expect(stored()).toBe(' id2-rewritten')
      cleanup()
    }
  })

  it('leaves a choice alone that was made in another tab', async () => {
    const name = 'signalk-embedded-webapp-proxy.firstApp'
    const twin = { ...APPS[0]!, index: 4, name: 'Twin' }
    window.localStorage.setItem(name, 'grafana id0')
    await renderPanel()
    // Without the event, for example because this tab was asleep.
    window.localStorage.setItem(name, 'portainer id1')
    serve([...APPS, twin])
    fireEvent(document, new Event('visibilitychange'))
    await settle()
    expect(window.localStorage.getItem(name)).toBe('portainer id1')

    // The other tab may not know yet that there are two of them.
    window.localStorage.setItem(name, 'grafana id0')
    fireEvent(window, new Event('storage'))
    await settle()
    expect(window.localStorage.getItem(name)).toBe('?')
  })

  it('shows at once what was chosen in another tab', async () => {
    const name = 'signalk-embedded-webapp-proxy.firstApp'
    window.localStorage.setItem(name, 'grafana id0')
    await renderPanel()
    openMenu('Grafana')
    window.localStorage.removeItem(name)
    fireEvent(window, new Event('storage'))
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' })).not.toBeChecked()
  })

  it('asks again when the choice fits two entries, and does not offer it for them', async () => {
    const stored = (): string | null =>
      window.localStorage.getItem('signalk-embedded-webapp-proxy.firstApp')
    window.localStorage.setItem('signalk-embedded-webapp-proxy.firstApp', ' id2')
    await renderPanel([APPS[2]!, { ...APPS[2]!, index: 3, name: 'Twin' }])
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The app that you wanted to see first')
    expect(screen.getByRole('status')).toHaveTextContent('not possible for two entries with the')
    expect(stored()).toBe('?')

    fireEvent.click(tile('Twin'))
    openMenu('Twin')
    expect(screen.getByRole('menuitem', { name: 'Reload this app' })).toBeInTheDocument()
    expect(screen.queryByText('Show this app first')).not.toBeInTheDocument()

    // Also when only one of them is left: it can be the other one.
    cleanup()
    goTo(addressOf())
    await renderPanel([{ ...APPS[2]!, index: 0, name: 'Twin' }])
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).not.toHaveTextContent('not possible')
    fireEvent.click(tile('Twin'))
    openMenu('Twin')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    expect(stored()).toBe(' id2')
  })

  it('works when the browser blocks storage', async () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    await renderPanel()
    fireEvent.click(tile('Portainer'))
    openMenu('Portainer')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    expect(screen.getByTitle('Portainer')).toBeInTheDocument()
  })
})

describe('switching between apps', () => {
  it('marks the current app and keeps the bar on screen', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Grafana')
    switchTo('Portainer')
    expect(within(tabs()).getByRole('link', { current: 'page' })).toHaveTextContent('Portainer')
  })

  it('keeps an app running in the background, so nothing typed is lost', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    const frame = screen.getByTitle('Grafana')
    switchTo('Portainer')
    expect(frame).toBeInTheDocument()
    expect(frame).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    fireEvent.click(tile('Grafana'))
    expect(screen.getByTitle('Grafana')).toBe(frame)
    expect(frame).toBeVisible()
  })

  it('stops the app that was used longest ago when too many are running', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    switchTo('Portainer')
    switchTo('Node-RED')
    switchTo('Freeboard')
    expect(screen.queryByTitle('Grafana')).not.toBeInTheDocument()
    for (const name of ['Portainer', 'Node-RED', 'Freeboard']) {
      expect(screen.getByTitle(name)).toBeInTheDocument()
    }
  })

  it('returns to the previous app and then to the list with the Back button', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    switchTo('Portainer')
    await goBack()
    expect(screen.getByTitle('Grafana')).toBeVisible()
    await goBack()
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })
})

describe('the Back button, when another app has got the name since', () => {
  const [grafana, ...others] = APPS
  const replaceGrafana = async (): Promise<void> => {
    serve([{ ...grafana!, id: 'new', name: 'Other' }, ...others])
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
  }
  const expectList = (): void => {
    expect(screen.getByRole('status')).toHaveTextContent('The app was closed because it was')
    expect(document.querySelector('iframe[title=Other]')).not.toBeInTheDocument()
    expect(window.location.href).toBe(`http://localhost${addressOf()}`)
  }

  it('leads to the list and not to that app', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    switchTo('Portainer')
    await replaceGrafana()
    await goBack()
    expectList()
    // The user can open it, and Back leads to it from then on.
    fireEvent.click(tile('Other'))
    switchTo('Portainer')
    await goBack()
    expect(screen.getByTitle('Other')).toBeVisible()
  })

  it('also when that app is open and the user goes back several steps', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    switchTo('Portainer')
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    await replaceGrafana()
    fireEvent.click(tile('Other'))
    expect(screen.getByTitle('Other')).toBeVisible()
    await goBack(3)
    expect(screen.getByRole('status')).toHaveTextContent('The app was closed because it was')
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
  })

  it('also from another page of the admin UI', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    window.history.pushState(null, '', '#/dashboard')
    cleanup()
    serve([{ ...grafana!, id: 'new', name: 'Other' }, ...others])
    await goBack()
    render(<AppPanel />)
    await settle()
    expectList()
  })
})

it('needs no extra Back step after tapping the open app again', async () => {
  await renderPanel()
  fireEvent.click(tile('Grafana'))
  switchTo('Grafana')
  switchTo('Grafana')
  await goBack()
  expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument()
})

describe('the page address', () => {
  it('changes in a way that older admin pages do not react to', async () => {
    const onHashChange = jest.fn()
    window.addEventListener('hashchange', onHashChange)
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    expect(window.location.href).toBe(`http://localhost${addressOf('grafana')}`)
    switchTo('Portainer')
    await goBack()
    expect(screen.getByRole('link', { current: 'page' })).toHaveTextContent('Grafana')
    await settle()
    expect(onHashChange).not.toHaveBeenCalled()
    window.removeEventListener('hashchange', onHashChange)
  })

  it('says in links which app was meant, but not in bookmarks', async () => {
    goTo(addressOf('grafana&appId=id0/'))
    await renderPanel()
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
    expect(window.location.href).toBe(`http://localhost${addressOf('grafana')}`)
    cleanup()

    // In the meantime, the name has been given to another app. As long as that is
    // not known, the link stays as it is: the user may load the page again.
    goTo(addressOf('grafana&appId=old'))
    appsAnswer = () => Promise.reject(new Error('offline'))
    render(<AppPanel />)
    await settle()
    expect(window.location.href).toBe(`http://localhost${addressOf('grafana&appId=old')}`)
    cleanup()
    await renderPanel()
    expect(document.querySelector('iframe')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The app was closed because it was')
    expect(window.location.href).toBe(`http://localhost${addressOf()}`)
    fireEvent.click(tile('Grafana'))
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
  })

  it('opens nothing before it is clear which app was meant', () => {
    // React 16 draws the list before the panel knows that it is complete.
    const { result, rerender } = renderHook(
      ({ isReady }) => useOpenApp(APPS, 'grafana', isReady, 'old'),
      { initialProps: { isReady: false } },
    )
    expect(result.current).toEqual({ app: undefined, gone: null })
    rerender({ isReady: true })
    expect(result.current).toMatchObject({ app: undefined, gone: { id: 'old' } })
  })

  it('is understood with the slash that newer servers add', async () => {
    goTo('/admin/?app=grafana/' + PAGE)
    await renderPanel()
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
    switchTo('Portainer')
    expect(window.location.href).toBe(`http://localhost${addressOf('portainer')}`)
  })

  it('is left alone when the panel is closed, for the Back button of older servers', async () => {
    goTo(addressOf('grafana').replace('?', '?theme=dark&'))
    await renderPanel()
    window.history.pushState(null, '', '#/dashboard')
    cleanup()
    expect(window.location.href).toBe('http://localhost/admin/?theme=dark&app=grafana#/dashboard')
  })
})

describe('the keyboard focus', () => {
  const currentTab = (): HTMLElement => screen.getByRole('link', { current: 'page' })

  it('follows the view when the control that was used is gone', async () => {
    await renderPanel()
    tile('Grafana').focus()
    fireEvent.click(tile('Grafana'))
    expect(currentTab()).toHaveFocus()

    const apps = screen.getByRole('button', { name: 'Apps' })
    apps.focus()
    fireEvent.click(apps)
    expect(screen.getByRole('heading', { name: 'Apps' })).toHaveFocus()

    fireEvent.click(tile('Portainer'))
    currentTab().focus()
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    const handle = screen.getByRole('button', { name: 'Show the app bar' })
    expect(handle).toHaveFocus()
    fireEvent.click(handle)
    expect(currentTab()).toHaveFocus()
  })

  it('returns to the menu button after a choice', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show this app first' }))
    expect(screen.getByRole('button', { name: 'More for Grafana' })).toHaveFocus()
  })

  it('comes back from an app that is hidden now', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    // The user has worked in the app. Hiding it does not take the focus from it.
    screen.getByTitle('Grafana').focus()
    await goBack()
    expect(screen.getByRole('heading', { name: 'Apps' })).toHaveFocus()
  })

  it('is not taken from the rest of the admin page', async () => {
    await renderPanel([APPS[0]!])
    expect(document.body).toHaveFocus()
  })
})

describe('an open app', () => {
  it('shows what is happening until the app has loaded', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    expect(screen.getByRole('status')).toHaveTextContent('Opening Grafana')
    fireEvent.load(screen.getByTitle('Grafana'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('may use dialogs, downloads and log-in cookies, but not replace the whole page', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    const frame = screen.getByTitle('Grafana')
    const allowed = frame.getAttribute('sandbox')!.split(' ')
    expect(allowed).toEqual(
      expect.arrayContaining(['allow-same-origin', 'allow-modals', 'allow-downloads']),
    )
    expect(allowed.some((token) => /top-navigation|escape-sandbox/.test(token))).toBe(false)
    expect(frame).toHaveAttribute('referrerpolicy', 'same-origin')
  })

  it('can be reloaded, staying on the page it shows', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    const reload = jest.fn()
    Object.defineProperty(screen.getByTitle('Grafana'), 'contentWindow', {
      value: { location: { reload } },
    })
    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('goes back to its start page when it has left for another site', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    const frame = screen.getByTitle('Grafana')
    Object.defineProperty(frame, 'contentWindow', {
      get: () => {
        throw new DOMException('cross-origin', 'SecurityError')
      },
    })
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')
    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    await settle()
    expect(setSrc).toHaveBeenCalledWith(`${PLUGIN}/open/id0/grafana`)
  })

  it('shows the start page, which says what is wrong, when Signal K does not answer', async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    await settle()
    appsAnswer = () => Promise.reject(new Error('offline'))
    const setSrc = jest.spyOn(HTMLIFrameElement.prototype, 'src', 'set')
    openMenu('Grafana')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reload this app' }))
    await settle()
    expect(setSrc).toHaveBeenCalledWith(`${PLUGIN}/open/id0/grafana`)
    expect(screen.getByTitle('Grafana')).toBeInTheDocument()
  })
})

describe('the menu', () => {
  beforeEach(async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    openMenu('Grafana')
  })

  it('offers the app in a browser tab of its own', () => {
    const item = screen.getByRole('menuitem', { name: 'Open in a new browser tab' })
    expect(item).toHaveAttribute('href', `${PLUGIN}/open/id0/grafana`)
    expect(item).toHaveAttribute('target', '_blank')
  })

  it('can be used with the keyboard', () => {
    const menu = screen.getByRole('menu')
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^=menuitem]'))
    expect(items[0]).toHaveFocus()
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(items[1]).toHaveFocus()
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(items.at(-1)).toHaveFocus()
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'More for Grafana' })).toHaveFocus()
  })

  it('closes when the user taps elsewhere, also inside the app', () => {
    fireEvent.pointerDown(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    openMenu('Grafana')
    fireEvent.blur(window)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('full screen', () => {
  const enter = (): void =>
    void fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
  const showBar = (): void =>
    void fireEvent.click(screen.getByRole('button', { name: 'Show the app bar' }))

  beforeEach(async () => {
    await renderPanel()
    fireEvent.click(tile('Grafana'))
  })

  it('gives the app all the room, with a handle to get the bar back', () => {
    enter()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    showBar()
    expect(tabs()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    expect(tabs()).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show the app bar' })).not.toBeInTheDocument()
  })

  it('hides the bar again after switching, and when the user returns to the app', () => {
    enter()
    showBar()
    switchTo('Portainer')
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    showBar()
    fireEvent.blur(window)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('can be left from the list of apps', () => {
    enter()
    showBar()
    fireEvent.click(screen.getByRole('button', { name: 'Apps' }))
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    expect(screen.queryByRole('button', { name: 'Exit full screen' })).not.toBeInTheDocument()
  })

  it('starts without the bar each time', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show the app bar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    expect(screen.getByRole('button', { name: 'Show the app bar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Apps' })).not.toBeInTheDocument()
  })

  it('ends with the Escape key', () => {
    enter()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(tabs()).toBeInTheDocument()
  })

  it('is left again if the browser grants it too late', async () => {
    let grant: () => void = () => undefined
    const exit = jest.fn().mockResolvedValue(undefined)
    let element: Element | null = null
    Object.assign(HTMLElement.prototype, {
      requestFullscreen: () => new Promise<void>((resolve) => (grant = resolve)),
    })
    Object.assign(document, { exitFullscreen: exit })
    Object.defineProperty(document, 'fullscreenElement', { get: () => element, configurable: true })
    try {
      enter()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(exit).not.toHaveBeenCalled()
      element = document.body
      await act(async () => {
        grant()
        await Promise.resolve()
      })
      expect(exit).toHaveBeenCalledTimes(1)
      expect(tabs()).toBeInTheDocument()
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
      Reflect.deleteProperty(document, 'exitFullscreen')
      Reflect.deleteProperty(document, 'fullscreenElement')
    }
  })

  it('uses the whole screen where the browser allows it', () => {
    const request = jest.fn().mockResolvedValue(undefined)
    const exit = jest.fn().mockResolvedValue(undefined)
    Object.assign(HTMLElement.prototype, { requestFullscreen: request })
    Object.assign(document, { exitFullscreen: exit })
    let element: Element | null = null
    Object.defineProperty(document, 'fullscreenElement', { get: () => element, configurable: true })
    try {
      enter()
      expect(request).toHaveBeenCalledTimes(1)
      element = document.body
      fireEvent(document, new Event('fullscreenchange'))
      showBar()
      fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
      expect(exit).toHaveBeenCalledTimes(1)

      enter()
      element = null // left with the browser's own control
      fireEvent(document, new Event('fullscreenchange'))
      expect(tabs()).toBeInTheDocument()
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
      Reflect.deleteProperty(document, 'exitFullscreen')
      Reflect.deleteProperty(document, 'fullscreenElement')
    }
  })
})

describe('the height of the panel', () => {
  const panel = (): HTMLElement => document.querySelector<HTMLElement>('.ewp')!

  it('takes the rest of the window when the admin page does not give it a height', async () => {
    jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: 64 } as DOMRect)
    await renderPanel()
    expect(panel()).toHaveStyle({ height: 'calc(100vh - 64px)' })
  })

  it('is measured in its usual place, not while in full screen', async () => {
    const rect = jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: 64 } as DOMRect)
    await renderPanel()
    fireEvent.click(tile('Grafana'))
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    rect.mockReturnValue({ top: 0 } as DOMRect)
    fireEvent(window, new Event('resize'))
    rect.mockReturnValue({ top: 64 } as DOMRect)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(panel()).toHaveStyle({ height: 'calc(100vh - 64px)' })
  })

  it('fills the box even on a small phone in landscape', async () => {
    jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(215)
    await renderPanel()
    expect(panel()).toHaveStyle({ height: '100%' })
  })
})
