import { randomBytes } from 'crypto'
import type { IncomingMessage, ServerResponse } from 'http'
import { FAILURE_TEXT, type FailureReason } from './shared/failure'

/** Set on every error this plugin answers itself, so its page can tell when the app is back. */
export const ERROR_HEADER = 'X-Embedded-Webapp-Proxy-Error'

export interface ErrorAnswer {
  status: number
  /** Machine-readable cause, sent in {@link ERROR_HEADER}. */
  code: string
  /** The `error` text of the JSON answer. */
  error: string
  title: string
  message: string
  advice: string[]
}

/**
 * The answer for an app that is set up but cannot be reached. It leaves out the
 * app's address and the exact error: those are for the server log.
 */
export function unreachableAnswer(name: string, reason: FailureReason): ErrorAnswer {
  const { message, advice } = FAILURE_TEXT[reason]
  return {
    status: 502,
    code: reason,
    error: 'Application is not reachable',
    title: `${name} is not available right now`,
    message,
    advice,
  }
}

/** The answer for a page that was received, but could not be adjusted for the proxy. */
export function unusablePageAnswer(name: string, status: number, error: string): ErrorAnswer {
  return {
    status,
    code: 'unusable-page',
    error,
    title: `${name} cannot be shown right now`,
    message: 'The app answered, but its page could not be prepared for showing it here.',
    advice: [
      'Wait a moment. The page is tried again by itself.',
      'If this stays, turn off “Adjust the app’s links” in its settings.',
    ],
  }
}

export const NOT_STARTED_ANSWER: ErrorAnswer = {
  status: 503,
  code: 'not-started',
  error: 'Plugin is not started',
  title: 'Just a moment',
  message: 'The Embedded Webapp Proxy plugin is not running yet.',
  advice: [
    'If the settings were just saved, the app opens here by itself in a few seconds.',
    'If not, check that the plugin is enabled.',
  ],
}

/** The answer for an address that matches no configured app. */
export function unknownAppAnswer(appId: string): ErrorAnswer {
  return {
    status: 404,
    code: 'unknown-app',
    error: `No app found for "${appId}"`,
    title: 'This app is not set up',
    message: `There is no app called “${appId}”. It may have been renamed or removed.`,
    advice: ['Go back to the list of apps and choose one from there.'],
  }
}

/**
 * True when a person is about to look at the answer. An app's own background
 * requests must keep getting JSON.
 *
 * Browsers describe a request with Sec-Fetch-Dest only on https and localhost.
 * Elsewhere, Upgrade-Insecure-Requests tells page loads from background requests.
 */
export function isPageLoad(req: IncomingMessage): boolean {
  if (req.method !== 'GET' || !String(req.headers?.accept ?? '').includes('text/html')) return false
  const destination = req.headers['sec-fetch-dest']
  if (destination === undefined) return req.headers['upgrade-insecure-requests'] === '1'
  return ['document', 'iframe', 'frame'].includes(String(destination))
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

const PAGE_STYLE = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f4f7fb;color:#1b2733}
main{width:100%;max-width:480px}
h1{font-size:22px;line-height:1.3;margin:0 0 8px}
p{margin:0 0 16px}
ul{margin:0 0 24px;padding-left:20px}
li{margin-bottom:8px}
button{font:inherit;font-weight:600;min-height:44px;padding:0 20px;border:0;border-radius:8px;
background:#0b4fae;color:#fff;cursor:pointer}
button:focus-visible{outline:3px solid #7fb2ff;outline-offset:2px}
#state{display:inline-block;margin-left:12px;color:#51606f}
body.night{color-scheme:dark;background:#0d1319;color:#c3ced9}
.night button{background:#7fb2ff;color:#0b1a2b}.night #state{color:#8b9aa9}
`

// Checks run in the background until this plugin answers with something else
// than the error on the page: the app itself, or another error to explain. A
// check that gets no answer is given up, so that it cannot block later ones.
const PAGE_SCRIPT = `
(function(){
var button=document.getElementById('retry'),state=document.getElementById('state'),running=null;
// Same colours as the panel around it, or as the device when opened on its own.
function night(){
try{if(parent!==window)return !!parent.document.querySelector('.ewp-night')}catch(e){}
return matchMedia('(prefers-color-scheme:dark)').matches}
document.body.classList.toggle('night',night());
function check(byHand){
if(running){if(!byHand)return;running.abort()}
var self=running=new AbortController(),timer=setTimeout(function(){self.abort()},30000);
if(byHand)state.textContent='Checking\\u2026';
fetch(location.href,{cache:'no-store',redirect:'manual',signal:self.signal}).then(function(r){
if(r.headers.get('${ERROR_HEADER}')!==document.body.getAttribute('data-code')){location.reload();return}
if(byHand)state.textContent='Still not available';
}).catch(function(){if(byHand&&running===self)state.textContent='No answer yet'}).then(function(){
clearTimeout(timer);if(running===self)running=null});
}
button.addEventListener('click',function(){check(true)});
setInterval(function(){if(!document.hidden)check(false)},5000);
})();
`

function renderPage(answer: ErrorAnswer, nonce: string): string {
  const advice = answer.advice.map((line) => `<li>${escapeHtml(line)}</li>`).join('')
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${escapeHtml(answer.title)}</title><style nonce="${nonce}">${PAGE_STYLE}</style></head>` +
    `<body data-code="${escapeHtml(answer.code)}"><main><h1>${escapeHtml(answer.title)}</h1><p>${escapeHtml(answer.message)}</p>` +
    `<ul>${advice}</ul><button id="retry" type="button">Try again</button>` +
    `<span id="state" role="status"></span></main>` +
    `<script nonce="${nonce}">${PAGE_SCRIPT}</script></body></html>`
  )
}

/** Send a readable page to a person, or JSON to a program. */
export function sendError(req: IncomingMessage, res: ServerResponse, answer: ErrorAnswer): void {
  const headers = { [ERROR_HEADER]: answer.code, 'Cache-Control': 'no-store' }
  if (!isPageLoad(req)) {
    res.writeHead(answer.status, { ...headers, 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: answer.error, reason: answer.code }))
    return
  }
  const nonce = randomBytes(16).toString('base64')
  res.writeHead(answer.status, {
    ...headers,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'`,
  })
  res.end(renderPage(answer, nonce))
}
