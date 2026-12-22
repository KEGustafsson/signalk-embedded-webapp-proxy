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
  /** Technical information for whoever maintains the system. */
  detail?: string
}

/** The answer for an app that is set up but cannot be reached. */
export function unreachableAnswer(
  name: string,
  address: string,
  reason: FailureReason,
  detail: string,
): ErrorAnswer {
  const { message, advice } = FAILURE_TEXT[reason]
  return {
    status: 502,
    code: reason,
    error: 'Application is not reachable',
    title: `${name} is not available right now`,
    message,
    advice,
    detail: `${address}: ${detail}`,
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
 */
export function isPageLoad(req: IncomingMessage): boolean {
  if (req.method !== 'GET' || !String(req.headers?.accept ?? '').includes('text/html')) return false
  const destination = req.headers['sec-fetch-dest']
  return destination === undefined || ['document', 'iframe', 'frame'].includes(String(destination))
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
details{margin-top:24px;color:#51606f;font-size:14px}
summary{cursor:pointer;min-height:24px}
code{display:block;margin-top:8px;overflow-wrap:anywhere}
body.night{color-scheme:dark;background:#0d1319;color:#c3ced9}
.night button{background:#7fb2ff;color:#0b1a2b}.night #state,.night details{color:#8b9aa9}
`

// Reloads the page once this plugin no longer answers with an error, so
// nobody has to keep trying while an app starts up.
const PAGE_SCRIPT = `
(function(){
var button=document.getElementById('retry'),state=document.getElementById('state'),busy=false;
// Same colours as the panel around it, or as the device when opened on its own.
function night(){
try{if(parent!==window)return !!parent.document.querySelector('.ewp-night')}catch(e){}
return matchMedia('(prefers-color-scheme:dark)').matches}
document.body.classList.toggle('night',night());
function check(byHand){
if(busy)return;busy=true;
if(byHand)state.textContent='Checking\\u2026';
fetch(location.href,{cache:'no-store',redirect:'manual'}).then(function(r){
if(!r.headers.get('${ERROR_HEADER}')){location.reload();return}
if(byHand)state.textContent='Still not available';
}).catch(function(){if(byHand)state.textContent='No connection to Signal K'}).then(function(){busy=false});
}
button.addEventListener('click',function(){check(true)});
setInterval(function(){if(!document.hidden)check(false)},5000);
})();
`

function renderPage(answer: ErrorAnswer, nonce: string): string {
  const advice = answer.advice.map((line) => `<li>${escapeHtml(line)}</li>`).join('')
  const detail = answer.detail
    ? `<details><summary>Technical details</summary><code>${escapeHtml(answer.detail)}</code></details>`
    : ''
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${escapeHtml(answer.title)}</title><style nonce="${nonce}">${PAGE_STYLE}</style></head>` +
    `<body><main><h1>${escapeHtml(answer.title)}</h1><p>${escapeHtml(answer.message)}</p>` +
    `<ul>${advice}</ul><button id="retry" type="button">Try again</button>` +
    `<span id="state" role="status"></span>${detail}</main>` +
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
