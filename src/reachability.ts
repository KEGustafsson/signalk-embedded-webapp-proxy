import * as http from 'http'
import * as https from 'https'
import type { FailureReason } from './shared/failure'

const PROBE_TIMEOUT_MS = 4000
// Several browsers may show the app list at once. One round of probes serves
// them all.
const STATUS_CACHE_MS = 5000

const REASON_BY_CODE: Record<string, FailureReason> = {
  ECONNREFUSED: 'refused',
  ENOTFOUND: 'not-found',
  EAI_AGAIN: 'not-found',
  ETIMEDOUT: 'timeout',
  EHOSTUNREACH: 'timeout',
  EHOSTDOWN: 'timeout',
  ENETUNREACH: 'timeout',
  ABORT_ERR: 'timeout',
  EPROTO: 'protocol',
  ERR_SSL_WRONG_VERSION_NUMBER: 'protocol',
  ERR_SSL_PACKET_LENGTH_TOO_LONG: 'protocol',
  ECONNRESET: 'closed',
  EPIPE: 'closed',
  CERT_HAS_EXPIRED: 'certificate',
  CERT_NOT_YET_VALID: 'certificate',
  CERT_UNTRUSTED: 'certificate',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'certificate',
  SELF_SIGNED_CERT_IN_CHAIN: 'certificate',
  UNABLE_TO_GET_ISSUER_CERT: 'certificate',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'certificate',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'certificate',
  ERR_TLS_CERT_ALTNAME_INVALID: 'certificate',
}

/** Translate a connection error into a reason a person can act on. */
export function classifyError(err: unknown): FailureReason {
  if (typeof err !== 'object' || err === null) return 'unknown'
  const { code, errors } = err as { code?: unknown; errors?: unknown }
  const reason = typeof code === 'string' ? REASON_BY_CODE[code] : undefined
  if (reason) return reason
  // A name with both IPv4 and IPv6 addresses fails with one error per address.
  return Array.isArray(errors) && errors.length > 0 ? classifyError(errors[0]) : 'unknown'
}

export interface ProbeTarget {
  url: string
  allowSelfSigned: boolean
}

export type ProbeResult = { online: true } | { online: false; reason: FailureReason }

/**
 * Ask an app for its start page. Any answer except "not found" means that there
 * is something to open, even if it is an error or a redirect to a login page.
 * With `allowSlow`, it is enough that the app has accepted the connection.
 */
export function probe(
  target: ProbeTarget,
  timeoutMs = PROBE_TIMEOUT_MS,
  allowSlow = false,
): Promise<ProbeResult> {
  return new Promise<ProbeResult>((resolve) => {
    let connected = false
    const secure = target.url.startsWith('https:')
    const request = (secure ? https : http).get(
      target.url,
      {
        agent: false,
        headers: { accept: 'text/html,*/*' },
        signal: AbortSignal.timeout(timeoutMs),
        ...(secure ? { rejectUnauthorized: !target.allowSelfSigned } : {}),
      },
      (response) => {
        resolve(
          response.statusCode === 404 ? { online: false, reason: 'no-page' } : { online: true },
        )
        response.destroy()
      },
    )
    request.on('socket', (socket) =>
      socket.once(secure ? 'secureConnect' : 'connect', () => (connected = true)),
    )
    // Also fires after `response.destroy()`. The promise is settled by then.
    request.on('error', (err) => {
      const reason = classifyError(err)
      const isSlow = allowSlow && connected && reason === 'timeout'
      resolve(isSlow ? { online: true } : { online: false, reason })
    })
    // `get` throws for an address it cannot use at all.
  }).catch((err: unknown) => ({ online: false, reason: classifyError(err) }))
}

/**
 * However many pages wait for an app, it gets one request at a time from them.
 * It may just be starting, or have too much to do already.
 */
export function shareProbes(
  probeApp: (target: ProbeTarget) => Promise<ProbeResult>,
): (target: ProbeTarget) => Promise<ProbeResult> {
  const running = new Map<string, Promise<ProbeResult>>()
  return (target) => {
    const key = `${String(target.allowSelfSigned)} ${target.url}`
    let result = running.get(key)
    if (!result) {
      result = probeApp(target).finally(() => running.delete(key))
      running.set(key, result)
    }
    return result
  }
}

export type StatusTarget = ProbeTarget & {
  id: string
  /** A webapp of this Signal K server is there as long as the server is. */
  isLocal?: boolean
}

export type AppStatus = { index: number; id: string } & ProbeResult

/**
 * Report which apps are reachable. Null targets are configuration entries that
 * failed validation; they are left out, and the others keep their index.
 */
export function createStatusChecker(
  targets: (StatusTarget | null)[],
  probeApp: (target: ProbeTarget) => Promise<ProbeResult> = probe,
): () => Promise<AppStatus[]> {
  const check = (target: StatusTarget): Promise<ProbeResult> =>
    target.isLocal ? Promise.resolve({ online: true }) : probeApp(target)
  let latest: { at: number; result: Promise<AppStatus[]> } | null = null
  return () => {
    if (!latest || Date.now() - latest.at > STATUS_CACHE_MS) {
      const checks = targets.flatMap((target, index) =>
        target ? [check(target).then((result) => ({ index, id: target.id, ...result }))] : [],
      )
      latest = { at: Date.now(), result: Promise.all(checks) }
    }
    return latest.result
  }
}
