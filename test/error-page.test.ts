import type { IncomingMessage, ServerResponse } from 'http'
import { runInNewContext } from 'vm'
import { isPageLoad, sendError, unreachableAnswer, type ErrorAnswer } from '../src/error-page'

const request = (headers: Record<string, string>, method = 'GET'): IncomingMessage =>
  ({ method, headers }) as unknown as IncomingMessage

const HTML = { accept: 'text/html,application/xhtml+xml' }
// What browsers send for a page on plain http, where Sec-Fetch-Dest is missing.
const PAGE = { ...HTML, 'upgrade-insecure-requests': '1' }

function answerTo(req: IncomingMessage, name = 'Grafana') {
  const res = { writeHead: jest.fn(), end: jest.fn() }
  sendError(req, res as unknown as ServerResponse, unreachableAnswer(name, 'id-1', 'refused'))
  const [status, headers] = res.writeHead.mock.calls[0] as [number, Record<string, string>]
  return { status, headers, body: (res.end.mock.calls[0] as [string])[0] }
}

describe('isPageLoad', () => {
  it('is true for a browser opening a page or a frame', () => {
    expect(isPageLoad(request(PAGE))).toBe(true)
    expect(isPageLoad(request({ ...HTML, 'sec-fetch-dest': 'iframe' }))).toBe(true)
    expect(isPageLoad(request(PAGE, 'POST'))).toBe(true) // a form
    // Through the service worker of an app.
    const viaWorker = { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'navigate' }
    expect(isPageLoad(request({ ...HTML, ...viaWorker }))).toBe(true)
  })

  it('is false for background requests, even if they accept HTML', () => {
    expect(isPageLoad(request({ accept: '*/*' }))).toBe(false)
    expect(isPageLoad(request(HTML))).toBe(false)
    expect(isPageLoad(request({ ...HTML, 'sec-fetch-dest': 'empty' }))).toBe(false)
    expect(isPageLoad(request(HTML, 'POST'))).toBe(false)
    expect(isPageLoad(request(PAGE, 'HEAD'))).toBe(false)
  })
})

describe('sendError', () => {
  it('explains the problem to a person', () => {
    const { status, headers, body } = answerTo(request(PAGE))
    expect(status).toBe(502)
    expect(headers['Content-Type']).toContain('text/html')
    // So that a server in between recognises it.
    expect(headers['x-ewp-page']).toBe('1')
    expect(body).toContain('Grafana is not available right now')
    expect(body).toContain('no app is running at this address')
    expect(body).toMatch(/data-code="refused" data-app="id-1"/)
  })

  it('promises only what the page will do', () => {
    const page = (answer: Partial<ErrorAnswer>, method = 'GET'): string => {
      const res = { writeHead: jest.fn(), end: jest.fn() }
      const refused = unreachableAnswer('NAS', 'id-1', 'refused')
      sendError(request(PAGE, method), res as unknown as ServerResponse, { ...refused, ...answer })
      return (res.end.mock.calls[0] as [string])[0].replace(/<script[^]*$/, '')
    }
    const byItself = 'It opens here by itself as soon as it is ready.'
    const tells = 'This page tells you as soon as it is ready.'
    expect(page({ opensItself: true })).toContain(byItself)
    expect(page({ opensItself: false })).toContain(tells)
    expect(page({ opensItself: true }, 'POST')).toContain(tells)
    for (const code of ['unusable-page', 'changed', 'certificate']) {
      expect(page({ code, opensItself: true })).not.toMatch(/by itself|tells you/)
    }
  })

  it('never sends a form again', () => {
    const page = (method: string, originalUrl: string): string => {
      const res = { writeHead: jest.fn(), end: jest.fn() }
      const req = Object.assign(request(PAGE, method), { originalUrl })
      const answer = { ...unreachableAnswer('NAS', 'id-1', 'refused'), opensItself: true }
      sendError(req, res as unknown as ServerResponse, answer)
      return /<body[^>]*>/.exec((res.end.mock.calls[0] as [string])[0])![0]
    }
    const path = '/plugins/signalk-embedded-webapp-proxy/proxy/nas'
    expect(page('GET', `${path}/login`)).toContain(' data-opens-itself')
    // Relative: behind another server, the browser sees another address.
    for (const rest of ['', '/', '/login?next=/proxy/x', '/a/b/']) {
      const seen = (name: string): string => {
        const value = new RegExp(` data-${name}="([^"]*)"`).exec(page('POST', path + rest))![1]!
        return new URL(value, `http://other/pi${path}${rest}`).href
      }
      expect(seen('start')).toBe(`http://other/pi${path}/`)
      expect(page('POST', path + rest).includes(' data-root')).toBe(rest === '/')
      expect(seen('proof')).toMatch(/\/[0-9a-f]{12}$/)
      expect(seen('check').replace(/at=[0-9a-f]{12}/, 'at=key')).toBe(
        `http://other/pi${path}/__ewp-check__?at=key&#38;app=id-1`,
      )
    }
    expect(page('POST', `${path}/login`)).not.toContain('data-opens-itself')
    expect(page('POST', '/elsewhere')).not.toMatch(/data-(start|check|opens)/)
    // Where the panel opens an app.
    expect(page('GET', path.replace('/proxy/', '/open/id-1/'))).toContain(
      ' data-check="nas/__ewp-check__?at=',
    )
  })

  it('runs its own script and nothing else', () => {
    const { headers, body } = answerTo(request(PAGE))
    const nonce = /script-src 'nonce-([^']+)'/.exec(headers['Content-Security-Policy']!)![1]!
    expect(headers['Content-Security-Policy']).toContain("default-src 'none'")
    expect(body).toContain(`<script nonce="${nonce}">`)
  })

  it('escapes the name of the app', () => {
    const { body } = answerTo(request(PAGE), '<img src=x onerror=alert(1)>')
    expect(body).not.toContain('<img')
    expect(body).toContain('&#60;img')
  })

  it('answers programs with JSON', () => {
    const { status, body } = answerTo(request({ accept: 'application/json' }))
    expect(status).toBe(502)
    expect(JSON.parse(body)).toEqual({ error: 'Application is not reachable', reason: 'refused' })
  })
})

describe('the script of the error page', () => {
  type Listener = () => void
  let click: Listener
  let tick: () => Promise<void>
  let wwwAuthenticate: string | null
  type Answer = string | number | null | Error
  /** What the checks get: a problem, a status without one, or no answer at all. */
  let answers: (Answer | Promise<Answer>)[]
  let requests: string[]
  /** Requests that may change something. */
  let changes: string[]
  let reload: jest.Mock
  let state: { textContent: string }
  let page: { href: string; pathname: string; reload: jest.Mock }
  let checks: boolean
  let clock: number
  let night: boolean
  let repaint: Listener
  /** What the page around the error page looks like. Missing when it is opened on its own. */
  let panel: { isNight: boolean } | undefined
  let lastTimer = 0
  let timers: Map<number, { at: number; run: Listener }>
  /** Classes the script has set on the page. */
  let marks: string[]

  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  const pass = (ms: number): void => {
    clock += ms
    for (const [id, { at, run }] of timers) {
      if (at <= clock && timers.delete(id)) run()
    }
  }

  /** An answer that arrives when the test wants it to. */
  function later(): [Promise<Answer>, (answer: Answer) => Promise<void>] {
    let resolve: (answer: Answer) => void
    const answer = new Promise<Answer>((settled) => (resolve = settled))
    return [
      answer,
      (value) => {
        resolve(value)
        return settle()
      },
    ]
  }

  /** Runs the script like a browser would, with just enough of a page around it. */
  function open(
    code: string,
    app: string,
    visit = 'navigate',
    opensItself = true,
    start: string | null = null,
    address: string | null = './__ewp-check__?at=key',
    path: string | null = null,
  ): void {
    const { body } = answerTo(request(PAGE))
    const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(body)![1]!
    answers = []
    requests = []
    changes = []
    reload = jest.fn()
    state = { textContent: '' }
    checks = false
    wwwAuthenticate = null
    clock = 0
    timers = new Map()
    marks = []
    page = { href: '/proxy/grafana/', pathname: path ?? '', reload }
    const button = { addEventListener: (_: string, listener: Listener) => (click = listener) }
    const document = {
      hidden: false,
      body: {
        getAttribute: (name: string) =>
          new Map([
            ['data-code', code],
            ['data-app', app],
            ['data-check', address],
            ['data-proof', 'proof'],
            ['data-start', start],
          ]).get(name) ?? null,
        hasAttribute: (name: string) => (name === 'data-root' ? path !== null : opensItself),
        classList: {
          add: (name: string) => void marks.push(name),
          toggle: (_: string, on: boolean) => (night = on),
        },
      },
      getElementById: (id: string) => (id === 'retry' ? button : state),
    }
    const fetchPage = (
      url: string,
      init: { redirect: string; method: string },
    ): Promise<unknown> => {
      requests.push(url)
      if (init.method !== 'GET') changes.push(url)
      // A login page elsewhere can only be opened by the browser itself.
      expect(init.redirect).toBe('manual')
      return Promise.resolve(answers.shift()).then((answer) => {
        if (answer instanceof Error) throw answer
        const isElsewhere = answer === 'redirect'
        const next = /^next: (.*)/.exec(String(answer))?.[1]
        const reason = isElsewhere
          ? undefined
          : next
            ? 'changed'
            : String(answer ?? 'ready').replace('other: ', '')
        const statuses: Record<string, number> = { ready: 200, changed: 409, 'unknown-app': 404 }
        const status = typeof answer === 'number' ? answer : reason ? (statuses[reason] ?? 502) : 0
        const read = (): Promise<unknown> =>
          typeof answer === 'number' || isElsewhere
            ? Promise.reject(new SyntaxError('not JSON'))
            : Promise.resolve({
                ...(answer ? { reason } : { ready: true }),
                proof: /^(other|next): /.test(answer ?? '') ? undefined : 'proof',
                next,
              })
        return {
          type: isElsewhere ? 'opaqueredirect' : 'basic',
          status,
          ok: status === 200,
          json: read,
          headers: { get: () => wwwAuthenticate },
        }
      })
    }
    const setInterval = (check: Listener, ms: number): number => {
      if (ms === 1000) {
        repaint = check
        return 2
      }
      checks = true
      tick = async () => {
        pass(ms)
        if (checks) check()
        await settle()
      }
      return 1
    }
    const window = {}
    const parent = panel ? { document: { querySelector: () => panel?.isNight || null } } : window
    runInNewContext(script, {
      window,
      parent,
      matchMedia: () => ({ matches: true }),
      document,
      location: page,
      performance: { getEntriesByType: () => (visit ? [{ type: visit }] : []) },
      Date: { now: () => clock },
      fetch: fetchPage,
      setInterval,
      clearInterval: (timer: number) => timer === 1 && (checks = false),
      setTimeout: (run: Listener, ms: number): number => {
        timers.set(++lastTimer, { at: clock + ms, run })
        return lastTimer
      },
      clearTimeout: (id: number) => timers.delete(id),
      AbortController,
    })
  }

  it('uses the colours of the panel, or of the device when opened on its own', () => {
    panel = { isNight: false }
    open('refused', 'id-1')
    expect(night).toBe(false)
    // The panel changes its colours while the page is open.
    panel.isNight = true
    repaint()
    expect(night).toBe(true)
    panel = { isNight: true }
    open('refused', 'id-1')
    expect(night).toBe(true)
    panel = undefined
    open('refused', 'id-1')
    expect(night).toBe(true)
  })

  it('waits as long as the problem is the same, then opens the app', async () => {
    open('refused', 'id-1')
    answers = ['refused', new Error('offline'), null]
    await tick()
    await tick()
    expect(reload).not.toHaveBeenCalled()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
    // An app that remembers answers must not give the same one again.
    expect(requests).toEqual(
      [5000, 10_000, 15_000].map((time) => `./__ewp-check__?at=key&time=${time}`),
    )
  })

  it('gives the app the time it needs to open', async () => {
    open('refused', 'id-1')
    answers = [null]
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(state.textContent).toBe('Opening\u2026')
    expect(checks).toBe(false)

    // The user can be faster than a check that is under way.
    open('refused', 'id-1')
    answers = [null, null]
    click()
    await tick()
    expect(requests).toHaveLength(2)
    expect(reload).toHaveBeenCalledTimes(1)
    // It was a download, for example, and the page is still here.
    pass(20_000)
    expect(state.textContent).toBe('If nothing happens, go back or try again.')
    answers = [new Error('offline'), null]
    click()
    await settle()
    pass(20_000)
    expect(state.textContent).toBe('Signal K does not answer.')
    click()
    await settle()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not write over the news that the app was changed', async () => {
    open('refused', 'id-1')
    const [answer, arrive] = later()
    answers = [answer, null]
    click()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
    await arrive('changed')
    pass(20_000)
    expect(state.textContent).toContain('The settings of this app were changed')
  })

  it('is simply opened again when there is nothing to ask', async () => {
    open('not-started', '', 'navigate', false, null, null)
    expect(checks).toBe(false)
    click()
    await settle()
    expect(requests).toEqual([])
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['/plugins/x/proxy/pi', '/plugins/x/proxy/pi/'],
    ['/plugins/x/proxy/pi/', '/plugins/x/proxy/pi/'],
    ['/charts', '/charts/'],
  ])('finds the app when a server in between has added a slash to %s', async (path, app) => {
    open('refused', 'id-1', 'navigate', false, './', './__ewp-check__?at=key', path)
    answers = [null]
    click()
    await settle()
    const seen = (url: string): string => new URL(url, `http://boat${path}`).pathname
    expect(seen(requests[0]!)).toBe(`${app}__ewp-check__`)
    expect(seen(page.href)).toBe(app)
  })

  it('changes something only when the user wants the app that is there now', async () => {
    for (const [code, app] of [
      ['refused', 'id-1'],
      ['changed', ''],
      ['changed', 'id-2'],
    ] as const) {
      open(code, app)
      answers = [null, null]
      if (checks) await tick()
      click()
      await settle()
      expect(changes).toHaveLength(app === 'id-2' ? 1 : 0)
    }
  })

  it('takes only the plugin at its word', async () => {
    // Another app is at the address now, or a web server in front answers.
    open('refused', 'id-1')
    for (const [text, unproven] of [
      ['Signal K does not answer.', [502, 'other: timeout', 'other: not-started']],
      [
        'Select \u201cTry again\u201d to see whether the app is back.',
        [200, 404, 'other: ready', 'other: changed', 'other: unknown-app'],
      ],
    ] as const) {
      answers = [...unproven]
      while (answers.length > 0) {
        await tick()
        expect(state.textContent).toBe(text)
      }
    }
    // The user can still try again.
    expect(marks).toEqual([])
    // It can be a login page, which only the browser itself can open. Or not.
    answers = ['redirect', 'redirect']
    await tick()
    expect(state.textContent).toContain('You may have to log in again.')
    expect(reload).not.toHaveBeenCalled()
    click()
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)

    // The user can always open an app that is there, also one without this address.
    open('refused', 'id-1')
    answers = [502, 404]
    click()
    await settle()
    expect(state.textContent).toBe('Signal K does not answer.')
    expect(reload).not.toHaveBeenCalled()
    click()
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  describe('names the app before it opens another one', () => {
    const named = (name: string): string =>
      `\u201c${name}\u201d is at this address now. Select the button again to open it.`
    const clickAfter = async (ms: number): Promise<void> => {
      pass(ms)
      click()
      await settle()
    }

    it('and opens it after another click', async () => {
      open('refused', 'id-1')
      answers = ['next: Pi', 'next: Pi', 'next: Pi', 'next: <b>', 'next: <b>']
      await tick()
      expect(state.textContent).toBe('Select \u201cTry again\u201d to see whether the app is back.')
      await clickAfter(0)
      expect(state.textContent).toBe(named('Pi'))
      await tick() // does not take it away
      expect(state.textContent).toBe(named('Pi'))
      await clickAfter(0) // It is another one by now.
      expect(state.textContent).toBe(named('<b>'))
      expect(reload).not.toHaveBeenCalled()
      await clickAfter(1000)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('but not after a click that came before the user could read it', async () => {
      open('refused', 'id-1')
      answers = Array.from({ length: 6 }, () => 'next: Pi')
      await clickAfter(0)
      await clickAfter(200) // a double click
      expect(state.textContent).toBe(named('Pi'))
      await clickAfter(1000)
      expect(reload).toHaveBeenCalledTimes(1)

      open('refused', 'id-1')
      const [slow, arrive] = later()
      answers = [slow, 'next: Pi', 'next: Pi']
      click()
      await clickAfter(5000) // while it still says "Opening"
      await arrive('next: Pi')
      expect(state.textContent).toBe(named('Pi'))
      expect(reload).not.toHaveBeenCalled()
      await clickAfter(1000)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('and says so again after another message', async () => {
      open('refused', 'id-1')
      answers = ['next: Pi', new Error('offline'), 'next: Pi', new Error('offline'), 'next: Pi']
      await clickAfter(0)
      await tick()
      expect(state.textContent).toBe('Signal K does not answer.')
      await tick()
      expect(state.textContent).toBe(named('Pi'))
      await tick()
      await clickAfter(0)
      expect(state.textContent).toBe(named('Pi'))
      expect(reload).not.toHaveBeenCalled()
    })
  })

  it('shows another problem when there is one', async () => {
    open('refused', 'id-1')
    // An app that hangs up is often about to be ready. Opening the page now could spoil it.
    answers = ['closed', 'timeout']
    await tick()
    expect(reload).not.toHaveBeenCalled()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('leaves it to the user when the page may work only once', async () => {
    open('closed', 'id-1', 'navigate', false)
    answers = ['refused', null, 'closed', null]
    for (const text of ['', 'It is ready now.', '', 'It is ready now.']) {
      await tick()
      expect(state.textContent).toBe(text)
    }
    expect(reload).not.toHaveBeenCalled()
    answers = [null]
    click()
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['navigate', 1],
    ['reload', 2],
    ['', 2], // a browser that does not tell
  ])('does not hurry when opening it again has not helped (%s)', async (visit, checksNeeded) => {
    open('refused', 'id-1', visit)
    answers = Array.from({ length: checksNeeded }, () => null)
    for (let i = 1; i < checksNeeded; i++) await tick()
    expect(reload).not.toHaveBeenCalled()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('opens an app right away that was still off after opening it again', async () => {
    open('refused', 'id-1', 'reload')
    answers = ['refused', null]
    await tick()
    clock = 0
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stops when its address leads to another app', async () => {
    open('refused', 'id-1')
    answers = ['changed', null]
    await tick()
    await tick()
    expect(reload).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
    expect(state.textContent).toContain('settings of this app were changed')
    // Hides the advice, which is no longer true, and "Try again", which would open the other app.
    expect(marks).toEqual(['changed'])
  })

  it('stops when its app has been removed', async () => {
    open('refused', 'id-1')
    answers = ['unknown-app', null]
    await tick()
    await tick()
    expect(reload).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
  })

  it.each([true, false])(
    'does not take an expired login for an app that is back (opens itself: %s)',
    async (opensItself) => {
      open('refused', 'id-1', 'navigate', opensItself)
      answers = [401, 403, 'refused', 401, 401]
      for (const text of [
        'Please log in to Signal K again.',
        'Please log in to Signal K again.',
        '',
      ]) {
        await tick()
        expect(state.textContent).toBe(text)
      }
      // Signal K would answer only with "Unauthorized", and this page would be gone.
      click()
      await settle()
      expect(state.textContent).toBe('Please log in to Signal K again.')
      expect(reload).not.toHaveBeenCalled()
      // A web server in front of Signal K makes the browser ask for the login.
      wwwAuthenticate = 'Basic'
      click()
      await settle()
      expect(reload).toHaveBeenCalledTimes(1)
    },
  )

  it('goes on at the start page after a form could not be sent', async () => {
    open('refused', 'id-1', 'navigate', false, '/proxy/nas/')
    answers = [null, null]
    await tick()
    expect(state.textContent).toBe('It is ready now.')
    click()
    await settle()
    expect(page.href).toBe('/proxy/nas/')
    expect(reload).not.toHaveBeenCalled()
  })

  it('forgets an old message while an app is still starting', async () => {
    open('refused', 'id-1')
    answers = [new Error('offline'), 'closed']
    await tick()
    expect(state.textContent).toBe('Signal K does not answer.')
    await tick()
    expect(state.textContent).toBe('')
    expect(reload).not.toHaveBeenCalled()
  })

  it('says what it is waiting for, as long as that is true', async () => {
    open('refused', 'id-1')
    answers = ['not-started', new Error('offline'), 'not-started', 502, 'refused', null]
    for (let i = 0; i < 2; i++) {
      await tick()
      expect(state.textContent).toBe('Signal K is still starting this plugin.')
      await tick()
      expect(state.textContent).toBe('Signal K does not answer.')
    }
    await tick()
    expect(state.textContent).toBe('')
    expect(reload).not.toHaveBeenCalled()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['unknown-app', ''], // another app may be set up there later
    ['changed', ''],
    ['unusable-page', 'id-1'], // the app may have done already what the address asks for
  ])('leaves it to the user to open it again (%s)', async (code, app) => {
    open(code, app)
    expect(checks).toBe(false)
    answers = [null]
    click()
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('waits for the plugin at an address that names its app', async () => {
    open('not-started', 'id-1')
    answers = ['not-started', 'changed']
    await tick()
    expect(state.textContent).toBe('')
    await tick()
    expect(state.textContent).toContain('The settings of this app were changed')
    expect(reload).not.toHaveBeenCalled()

    open('not-started', '')
    answers = ['not-started', null]
    await tick()
    expect(reload).not.toHaveBeenCalled()
    expect(state.textContent).toBe('')
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(2)
  })

  it.each([null, 'refused'])(
    'does not open an unknown app by itself once the plugin is there (%s)',
    async (answer) => {
      open('not-started', '', 'navigate', false)
      answers = ['not-started', answer]
      await tick()
      expect(state.textContent).toBe('')
      await tick()
      expect(state.textContent).toBe('It is ready now.')
      expect(reload).not.toHaveBeenCalled()
    },
  )

  it('opens the app again when the user asks for it, whatever the check says', async () => {
    open('refused', 'id-1', 'reload')
    answers = ['refused']
    click()
    expect(state.textContent).toBe('Opening…')
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(requests[0]).toBe('./__ewp-check__?at=key&again&time=0')
  })

  it.each([
    ['changed', 'settings of this app were changed'],
    ['not-started', 'still starting'],
    [new Error('offline'), 'does not answer'],
  ])('does not open just anything when the user asks (%s)', async (answer, text) => {
    open('refused', 'id-1')
    answers = [answer]
    click()
    await settle()
    expect(reload).not.toHaveBeenCalled()
    expect(state.textContent).toContain(text)
  })

  it('does not let the user wait for a check that is on its way', async () => {
    open('timeout', 'id-1')
    const [late, arrive] = later()
    answers = [late, null]
    await tick()
    await tick()
    expect(requests).toHaveLength(1)
    click()
    await settle()
    expect(requests.map((url) => url.includes('&again'))).toEqual([false, true])
    expect(reload).toHaveBeenCalledTimes(1)
    await arrive('timeout')
  })

  it('opens nothing any more after it has heard that the app was changed', async () => {
    open('refused', 'id-1')
    const [late, arrive] = later()
    answers = [late, 'changed']
    click()
    await tick()
    expect(marks).toEqual(['changed'])
    await arrive(null)
    expect(reload).not.toHaveBeenCalled()
    expect(state.textContent).toContain('settings of this app were changed')
  })
})
