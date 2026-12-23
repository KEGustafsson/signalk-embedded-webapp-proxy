import { createHash, randomBytes } from 'crypto'
import type { IncomingMessage, ServerResponse } from 'http'
import { FAILURE_TEXT, type FailureReason } from './shared/failure'

/**
 * Where an error page asks whether its app is back: an address below the one of
 * the app, which the plugin answers itself. The page does not ask at its own
 * address, because that may work only once, for example at the end of a login.
 *
 * It asks relative to where the browser sees the app. That is right behind
 * another web server, and when this Signal K server is itself an app of another
 * one. And should another app get the question, it does no harm there.
 *
 * When only one app of another Signal K server is set up here, both servers have
 * this address for it. So the page also says for which place it was made.
 */
export const CHECK_PATH = '__ewp-check__'

export interface Check {
  /** The app the page belongs to. Empty if it does not know one. */
  app: string
  /**
   * The user has clicked the button of the page. That opens it whether the app
   * runs or not, so it only matters which app is at the address.
   */
  again: boolean
  /**
   * The user wants the app that the page has named, instead of the one before.
   * Only this changes something, for all pages of this browser. So it is a POST,
   * and all other checks are not.
   */
  accepts: boolean
}

type RoutedRequest = IncomingMessage & { originalUrl?: string }

/** Where the app of a request is. */
function locate(
  req: RoutedRequest,
): { key: string; proof: string; start: string; rest: string } | undefined {
  const found = /^(\/[^?#]*?\/(?:proxy|open\/[^/?#]+)\/([^/?#]+))([^?#]*)/.exec(
    req.originalUrl ?? '',
  )
  if (!found) return undefined
  const [, app, place, rest] = found as unknown as [string, string, string, string]
  const depth = rest.split('/').length - 1
  const hash = createHash('sha256')
    .update(`${req.headers?.host ?? ''}${app}`)
    .digest('hex')
  return {
    /** The place, as this server sees it. Part of each check. */
    key: hash.slice(0, 12),
    /** Part of each answer: another app that gets the check cannot know it. */
    proof: hash.slice(12, 24),
    /** The start page of the app, relative to the address of the request. */
    start: depth === 0 ? `${place}/` : `./${'../'.repeat(depth - 1)}`,
    /** What the app gets of the address. */
    rest,
  }
}

/** Read a check, if this is one, and if it is about the app at this place. */
export function readCheck(req: RoutedRequest): Check | undefined {
  const place = locate(req)
  if (place?.rest !== `/${CHECK_PATH}`) return undefined
  const values = new URLSearchParams(req.originalUrl?.split('?', 2)[1])
  if (values.get('at') !== place.key) return undefined
  return {
    app: values.get('app') ?? '',
    again: values.has('again'),
    accepts: req.method === 'POST',
  }
}

/**
 * Says through which apps a page is requested, by their ids. An app can be another
 * Signal K server with this plugin. Its error pages repeat this in their checks,
 * so that each server in between can tell whether the app is still the same.
 */
export const VIA_HEADER = 'x-ewp-via'
const VIA_PATTERN = /^[0-9a-f]{12}(\.[0-9a-f]{12})*$/

/** The way that a request has come, or none if it is not one of this plugin. */
function wayOf(value: unknown): string[] {
  return typeof value === 'string' && VIA_PATTERN.test(value) ? value.split('.') : []
}

/** The check of a page that another server has made. Here it is just a request for an app. */
interface ForeignCheck {
  /** The user has clicked. Only then may the browser ask for a password. */
  again: boolean
  /**
   * Whether the page came from this app. If a web server in between has dropped
   * the header, nobody knows, and the check is a request like any other.
   */
  isFor: (appId: string) => boolean
}

export function readForeignCheck(req: RoutedRequest): ForeignCheck | undefined {
  const [path, query] = (req.originalUrl ?? '').split('?', 2)
  if (!path?.endsWith(`/${CHECK_PATH}`)) return undefined
  const values = new URLSearchParams(query)
  const way = wayOf(values.get('via'))
  // An app can have a page of this name for something else.
  if (!/^[0-9a-f]{12}$/.test(values.get('at') ?? '') || !values.has('time')) return undefined
  return {
    again: values.has('again'),
    isFor: (appId) => {
      const here = [...wayOf(req.headers?.[VIA_HEADER]), appId]
      return way.length === 0 || here.every((id, index) => id === way[index])
    },
  }
}

/** What to tell the app that gets this request, if it may answer with an error page. */
export function wayTo(appId: string, req: RoutedRequest): string | undefined {
  if (!isPageLoad(req) && !readForeignCheck(req)) return undefined
  return [...wayOf(req.headers[VIA_HEADER]), appId].join('.')
}

/** The app is back, or, after "Try again", still the same. */
export function sendReady(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ ready: true, proof: locate(req)?.proof }))
}

export interface ErrorAnswer {
  status: number
  /** Machine-readable cause, the `reason` of the JSON answer. */
  code: string
  /** The `error` text of the JSON answer. */
  error: string
  title: string
  message: string
  advice: string[]
  /** Text of the button that opens the page again, if it is not "Try again". */
  button?: string
  /** The app that could not be shown, if there is one. */
  appId?: string
  /**
   * Whether the page may be opened again without asking the user. Not if its
   * address may work only once and the app may have got it already, nor if it
   * could lead to another app by then.
   */
  opensItself?: boolean
}

/**
 * The answer for an app that is set up but cannot be reached. It leaves out the
 * app's address and the exact error: those are for the server log.
 */
export function unreachableAnswer(name: string, appId: string, reason: FailureReason): ErrorAnswer {
  const { message, advice } = FAILURE_TEXT[reason]
  return {
    status: 502,
    code: reason,
    error: 'Application is not reachable',
    title: `${name} is not available right now`,
    message,
    advice,
    appId,
  }
}

/** The answer for a page that was received, but could not be adjusted for the proxy. */
export function unusablePageAnswer(
  name: string,
  appId: string,
  status: number,
  error: string,
): ErrorAnswer {
  return {
    status,
    code: 'unusable-page',
    error,
    title: `${name} cannot be shown right now`,
    message: 'The app answered, but its page could not be prepared for showing it here.',
    advice: [
      'Wait a moment, then try again.',
      'If this stays, turn off “Adjust the app’s links” in its settings.',
    ],
    appId,
  }
}

/** Refuses a check of the error page when its address now leads to another app. */
export const CHANGED_ANSWER: ErrorAnswer = {
  status: 409,
  code: 'changed',
  error: 'The settings of this app were changed',
  title: 'The settings of this app were changed',
  message: 'Its address may lead to another app now.',
  advice: ['Open it again from the list of apps.'],
}

/**
 * For the check of another server, when its app is here again, but this browser
 * has opened another one at the address since. What that has left in the browser
 * is not for this app, so the check does not get there. After a click, the page
 * is loaded again, and the user can choose.
 */
export const OTHER_OPENED_ANSWER: ErrorAnswer = {
  ...CHANGED_ANSWER,
  code: 'other-opened',
  error: 'This browser has opened another app at this address',
}

/**
 * The same, for a page. It names the app that is at the address now, and only
 * that one is opened from here: the settings can be changed again meanwhile.
 */
export function changedAnswer(name: string, appId: string): ErrorAnswer {
  return {
    ...CHANGED_ANSWER,
    message: `“${name}” is at this address now.`,
    advice: ['To open another app, go back to the list of apps.'],
    button: `Open “${name}”`,
    appId,
  }
}

export const NOT_STARTED_ANSWER: ErrorAnswer = {
  status: 503,
  code: 'not-started',
  error: 'Plugin is not started',
  title: 'Just a moment',
  message: 'The Embedded Webapp Proxy plugin is not running yet.',
  advice: [
    'If the settings were just saved, wait a few seconds.',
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
 * True when a person is about to look at the answer, also after sending a form.
 * An app's own background requests must keep getting JSON.
 *
 * Browsers describe a request with Sec-Fetch-Dest only on https and localhost.
 * Elsewhere, Upgrade-Insecure-Requests tells page loads from background requests.
 */
export function isPageLoad(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'POST') return false
  if (!String(req.headers?.accept ?? '').includes('text/html')) return false
  // With a service worker, the destination of a page is not sent.
  if (req.headers['sec-fetch-mode'] === 'navigate') return true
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
main{width:100%;max-width:480px;overflow-wrap:anywhere}
h1{font-size:22px;line-height:1.3;margin:0 0 8px}
p{margin:0 0 16px}
ul{margin:0 0 24px;padding-left:20px}
li{margin-bottom:8px}
button{font:inherit;font-weight:600;min-height:44px;padding:0 20px;border:0;border-radius:8px;
background:#0b4fae;color:#fff;cursor:pointer}
.changed p,.changed ul,.changed button{display:none}
.changed #state{margin-left:0}
button:focus-visible{outline:3px solid #2f7be8;outline-offset:2px}
#state{display:inline-block;margin-left:12px;color:#51606f}
body.night{color-scheme:dark;background:#0d1319;color:#c3ced9}
.night button{background:#7fb2ff;color:#0b1a2b}.night button:focus-visible{outline-color:#7fb2ff}.night #state{color:#8b9aa9}
`

/** Problems that end only when the user does something. */
const NOT_CHECKED = ['unusable-page', 'unknown-app', 'changed']

// Checks whether the app is back, for as long as the page is open: an app may be
// started hours later. Then it opens the page again, or, if that is for the user
// to decide, says that the app is ready. It also opens the page again to show
// another problem. If that has not helped, it waits before it does so again.
//
// While it opens the app, it does not check any more. An app that needs long for
// its start page would otherwise have to begin again after each check. If it is
// a download, the page stays.
//
// A server in between can add the slash at the end of the address (data-root).
// The addresses in the page are then right for that server, not for the browser.
//
// Each check has another address (time). An app can have a service worker, which
// would give the same answer again.
//
// The page stays with its app. While the plugin restarts it waits, and when its
// address leads to another app or none, it stops.
//
// After a form could not be sent, "Try again" leads to the start page of the
// app, because loading this page again would send the form once more.
//
// Only an answer of the plugin that made the page (proof) lets something happen
// by itself, or stops the checks. Others come from Signal K, when the login has
// expired, from a web server in front of it, or from another app that is at the
// address now. A redirect often leads to a login page, which only the browser
// itself can open. The user can open whatever answers: most apps have no page at
// the address of the check, but that says nothing about their other pages. But a
// server in between can say that another app is there now (changed). Then the page
// does not open it, and goes on checking in case the address is given back.
const PAGE_SCRIPT = `
(function(){
var body=document.body,button=document.getElementById('retry'),state=document.getElementById('state');
var code=body.getAttribute('data-code'),app=body.getAttribute('data-app'),address=body.getAttribute('data-check'),proof=body.getAttribute('data-proof'),running=false,over=false,opening=false,timer,late;
var opened=Date.now(),visit=performance.getEntriesByType('navigation')[0];
var wait=visit&&visit.type!=='reload'?0:10000;
var opensItself=body.hasAttribute('data-opens-itself'),start=body.getAttribute('data-start');
if(body.hasAttribute('data-root')&&!/\\/$/.test(location.pathname)){
var here='./'+location.pathname.replace(/^.*\\//,'')+'/';address=here+address;if(start)start=here+start}
function say(text){if(state.textContent!==text)state.textContent=text}
// Same colours as the panel around it, or as the device when opened on its own.
// They can change while the page is open.
function night(){
try{if(parent!==window)return !!parent.document.querySelector('.ewp-night')}catch(e){}
return matchMedia('(prefers-color-scheme:dark)').matches}
function paint(){body.classList.toggle('night',night())}
paint();setInterval(paint,1000);
function go(){opening=true;clearInterval(timer);say('Opening\\u2026');late=setTimeout(function(){if(!over)say('If nothing happens, go back or try again.')},20000);if(start)location.href=start;else location.reload()}
function read(r){
if(r.type==='opaqueredirect'||r.status===401||r.status===403)return{};
return r.json().catch(function(){if(r.status<500)return{};throw 0})}
function check(clicked){
if(!address){go();return Promise.resolve()}
var abort=new AbortController(),limit=setTimeout(function(){abort.abort()},15000),r;
return fetch(address+(clicked?'&again':'')+'&time='+Date.now(),{method:clicked&&app&&code==='changed'?'POST':'GET',cache:'no-store',redirect:'manual',signal:abort.signal}).then(function(response){
r=response;return read(r)}).then(function(answer){
if(over||opening&&!clicked)return;
var now=answer.reason,login=r.status===401||r.status===403;
var ours=answer.proof===proof;
if(now==='changed'||ours&&app&&now==='unknown-app'){
if(ours){over=true;clearInterval(timer);body.classList.add('changed')}
say('The settings of this app were changed. Open it again from the list of apps.')}
else if(ours&&app&&now==='not-started'&&(clicked||now!==code))say('Signal K is still starting this plugin.');
else if(login&&!(clicked&&r.headers.get('WWW-Authenticate')))say('Please log in to Signal K again.');
else if(clicked){if(now||r.status<500)go();else throw 0}
else if(r.type==='opaqueredirect')say('You may have to log in again. Select \\u201cTry again\\u201d to go on.');
else if(!ours){if(r.status<500)say('Select \\u201cTry again\\u201d to see whether the app is back.');else throw 0}
else if(now===code){wait=0;say('')}
else if(!opensItself&&(!now||code==='not-started'))say('It is ready now.');
else if(opensItself&&now!=='closed'&&Date.now()-opened>=wait)go();
else say('')
}).catch(function(){if(!over&&(clicked||!opening))say('Signal K does not answer.')}).then(function(){clearTimeout(limit)});
}
button.addEventListener('click',function(){clearTimeout(late);say('Opening\\u2026');check(true)});
if(address&&${JSON.stringify(NOT_CHECKED)}.indexOf(code)<0)timer=setInterval(function(){
if(running||document.hidden)return;
running=true;check(false).then(function(){running=false})},5000);
})();
`

const OPENS_ITSELF = ' data-opens-itself'

/**
 * How the page may be opened again. After a form could not be sent, only from
 * the start page of the app: loading the page again would send the form twice.
 */
function wayBack(req: RoutedRequest, answer: ErrorAnswer): string {
  if (req.method === 'GET') return answer.opensItself ? OPENS_ITSELF : ''
  const place = locate(req)
  return place ? ` data-start="${escapeHtml(place.start)}"` : ''
}

/** What the page does while it is open. */
function outlook(answer: ErrorAnswer, back: string): string {
  // Other settings are needed. With them, it is opened from the list of apps again.
  const needsSettings = ['certificate', 'protocol'].includes(answer.code)
  if (needsSettings || NOT_CHECKED.includes(answer.code)) return ''
  return back === OPENS_ITSELF
    ? '<p>It opens here by itself as soon as it is ready.</p>'
    : '<p>This page tells you as soon as it is ready.</p>'
}

function renderPage(req: RoutedRequest, answer: ErrorAnswer, nonce: string): string {
  const back = wayBack(req, answer)
  const place = locate(req)
  const way = wayOf(req.headers[VIA_HEADER]).join('.')
  const via = way && `&via=${way}`
  const address =
    place &&
    `${place.start}${CHECK_PATH}?at=${place.key}&app=${encodeURIComponent(answer.appId ?? '')}${via}`
  const check = address
    ? ` data-check="${escapeHtml(address)}" data-proof="${place.proof}"${place.rest === '/' ? ' data-root' : ''}`
    : ''
  const advice = answer.advice.map((line) => `<li>${escapeHtml(line)}</li>`).join('')
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${escapeHtml(answer.title)}</title><style nonce="${nonce}">${PAGE_STYLE}</style></head>` +
    `<body data-code="${escapeHtml(answer.code)}" data-app="${escapeHtml(answer.appId ?? '')}"${check}${back}><main><h1>${escapeHtml(answer.title)}</h1><p>${escapeHtml(answer.message)}</p>` +
    `<ul>${advice}</ul>${outlook(answer, back)}<button id="retry" type="button">${escapeHtml(answer.button ?? 'Try again')}</button>` +
    `<span id="state" role="status"></span></main>` +
    `<script nonce="${nonce}">${PAGE_SCRIPT}</script></body></html>`
  )
}

/** Send a readable page to a person, or JSON to a program. */
export function sendError(req: IncomingMessage, res: ServerResponse, answer: ErrorAnswer): void {
  const headers = { 'Cache-Control': 'no-store' }
  if (!isPageLoad(req)) {
    res.writeHead(answer.status, { ...headers, 'Content-Type': 'application/json' })
    const place = locate(req)
    const proof = place?.rest === `/${CHECK_PATH}` ? { proof: place.proof } : {}
    res.end(JSON.stringify({ error: answer.error, reason: answer.code, ...proof }))
    return
  }
  const nonce = randomBytes(16).toString('base64')
  res.writeHead(answer.status, {
    ...headers,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'`,
  })
  res.end(renderPage(req, answer, nonce))
}
