import type { AddressInfo } from 'net'
import * as http from 'http'
import * as net from 'net'
import {
  classifyError,
  createStatusChecker,
  probe,
  shareProbes,
  type ProbeResult,
  type ProbeTarget,
} from '../src/reachability'

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  )
}

const target = (url: string): ProbeTarget & { id: string } => ({
  id: `id of ${url}`,
  url,
  allowSelfSigned: false,
})

describe('classifyError', () => {
  it.each([
    ['ECONNREFUSED', 'refused'],
    ['ENOTFOUND', 'not-found'],
    ['EHOSTUNREACH', 'timeout'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'certificate'],
    ['EPROTO', 'protocol'],
    ['ECONNRESET', 'closed'],
    ['SOMETHING_ELSE', 'unknown'],
  ])('reads %s as "%s"', (code, reason) => {
    expect(classifyError(Object.assign(new Error('x'), { code }))).toBe(reason)
  })

  it('looks inside the combined error of a name with several addresses', () => {
    const refused = Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
    expect(classifyError(new AggregateError([refused, refused]))).toBe('refused')
  })

  it('copes with values that are not errors', () => {
    expect(classifyError(undefined)).toBe('unknown')
    expect(classifyError('ECONNREFUSED')).toBe('unknown')
  })
})

describe('probe', () => {
  const servers: net.Server[] = []
  const start = (server: net.Server): Promise<number> => {
    servers.push(server)
    return listen(server)
  }

  afterEach(() => {
    for (const server of servers.splice(0)) server.close()
  })

  it('counts any HTTP answer as online, even an error', async () => {
    const port = await start(http.createServer((_req, res) => res.writeHead(500).end('broken')))
    await expect(probe(target(`http://127.0.0.1:${port}/`))).resolves.toEqual({ online: true })
  })

  it('reports a start page that does not exist', async () => {
    const port = await start(http.createServer((_req, res) => res.writeHead(404).end()))
    await expect(probe(target(`http://127.0.0.1:${port}/wrong/`))).resolves.toEqual({
      online: false,
      reason: 'no-page',
    })
  })

  it('reports an address that cannot be used at all', async () => {
    await expect(probe(target('ftp://127.0.0.1/'))).resolves.toEqual({
      online: false,
      reason: 'unknown',
    })
  })

  it('reports an unused port as refused', async () => {
    const server = net.createServer()
    const port = await listen(server)
    await new Promise((resolve) => server.close(resolve))
    await expect(probe(target(`http://127.0.0.1:${port}/`))).resolves.toEqual({
      online: false,
      reason: 'refused',
    })
  })

  it('gives up on an app that accepts the connection but never answers', async () => {
    const sockets: net.Socket[] = []
    const port = await start(net.createServer((socket) => void sockets.push(socket)))
    await expect(probe(target(`http://127.0.0.1:${port}/`), 50)).resolves.toEqual({
      online: false,
      reason: 'timeout',
    })
    // Enough for an error page that waits for the app to come back.
    await expect(probe(target(`http://127.0.0.1:${port}/`), 50, true)).resolves.toEqual({
      online: true,
    })
    for (const socket of sockets) socket.destroy()
  })

  it('notices https:// in the address of an app that speaks plain http', async () => {
    const port = await start(http.createServer((_req, res) => res.end('ok')))
    await expect(probe(target(`https://127.0.0.1:${port}/`))).resolves.toEqual({
      online: false,
      reason: 'protocol',
    })
  })
})

describe('createStatusChecker', () => {
  afterEach(() => void jest.restoreAllMocks())

  it('keeps the index of the remaining apps when one entry is invalid', async () => {
    const probeApp = jest.fn(
      (app: ProbeTarget): Promise<ProbeResult> =>
        Promise.resolve(
          app.url.endsWith('a') ? { online: true } : { online: false, reason: 'refused' },
        ),
    )
    const check = createStatusChecker([target('http://a'), null, target('http://b')], probeApp)
    await expect(check()).resolves.toEqual([
      { index: 0, id: 'id of http://a', online: true },
      { index: 2, id: 'id of http://b', online: false, reason: 'refused' },
    ])
  })

  it('answers several browsers with one round of probes, then refreshes', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000)
    const probeApp = jest.fn((): Promise<ProbeResult> => Promise.resolve({ online: true }))
    const check = createStatusChecker([target('http://a')], probeApp)
    await Promise.all([check(), check()])
    expect(probeApp).toHaveBeenCalledTimes(1)
    now.mockReturnValue(7000)
    await check()
    expect(probeApp).toHaveBeenCalledTimes(2)
  })
})

describe('shareProbes', () => {
  it('sends an app one request at a time, however many pages wait for it', async () => {
    const answers: ((result: ProbeResult) => void)[] = []
    const probeApp = jest.fn(
      (_app: ProbeTarget): Promise<ProbeResult> => new Promise((resolve) => answers.push(resolve)),
    )
    const ask = shareProbes(probeApp)
    const first = [ask(target('http://a')), ask(target('http://a'))]
    // Neither another app nor another way to reach it.
    void ask(target('http://b'))
    void ask({ ...target('http://a'), allowSelfSigned: true })
    expect(probeApp).toHaveBeenCalledTimes(3)
    answers[0]!({ online: false, reason: 'refused' })
    await expect(Promise.all(first)).resolves.toEqual([
      { online: false, reason: 'refused' },
      { online: false, reason: 'refused' },
    ])

    // The next page gets a new answer, not the old one.
    const next = ask(target('http://a'))
    expect(probeApp).toHaveBeenCalledTimes(4)
    answers[3]!({ online: true })
    await expect(next).resolves.toEqual({ online: true })
  })
})
