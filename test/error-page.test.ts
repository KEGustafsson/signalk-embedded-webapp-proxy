import type { IncomingMessage, ServerResponse } from 'http'
import { ERROR_HEADER, isPageLoad, sendError, unreachableAnswer } from '../src/error-page'

const request = (headers: Record<string, string>, method = 'GET'): IncomingMessage =>
  ({ method, headers }) as unknown as IncomingMessage

const HTML = { accept: 'text/html,application/xhtml+xml' }
// What browsers send for a page on plain http, where Sec-Fetch-Dest is missing.
const PAGE = { ...HTML, 'upgrade-insecure-requests': '1' }

function answerTo(req: IncomingMessage, name = 'Grafana') {
  const res = { writeHead: jest.fn(), end: jest.fn() }
  sendError(req, res as unknown as ServerResponse, unreachableAnswer(name, 'refused'))
  const [status, headers] = res.writeHead.mock.calls[0] as [number, Record<string, string>]
  return { status, headers, body: (res.end.mock.calls[0] as [string])[0] }
}

describe('isPageLoad', () => {
  it('is true for a browser opening a page or a frame', () => {
    expect(isPageLoad(request(PAGE))).toBe(true)
    expect(isPageLoad(request({ ...HTML, 'sec-fetch-dest': 'iframe' }))).toBe(true)
  })

  it('is false for background requests, even if they accept HTML', () => {
    expect(isPageLoad(request({ accept: '*/*' }))).toBe(false)
    expect(isPageLoad(request(HTML))).toBe(false)
    expect(isPageLoad(request({ ...HTML, 'sec-fetch-dest': 'empty' }))).toBe(false)
    expect(isPageLoad(request(PAGE, 'POST'))).toBe(false)
  })
})

describe('sendError', () => {
  it('explains the problem to a person', () => {
    const { status, headers, body } = answerTo(request(PAGE))
    expect(status).toBe(502)
    expect(headers['Content-Type']).toContain('text/html')
    expect(body).toContain('Grafana is not available right now')
    expect(body).toContain('no app is running at this address')
    expect(body).toContain('data-code="refused"')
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
    const { status, headers, body } = answerTo(request({ accept: 'application/json' }))
    expect(status).toBe(502)
    expect(JSON.parse(body)).toEqual({ error: 'Application is not reachable', reason: 'refused' })
    expect(headers[ERROR_HEADER]).toBe('refused')
  })
})
