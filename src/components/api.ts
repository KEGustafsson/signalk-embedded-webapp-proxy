import type { FailureReason } from '../shared/failure'

export const PLUGIN_ID = 'signalk-embedded-webapp-proxy'
const PLUGIN_PATH = `/plugins/${PLUGIN_ID}`

/** The plugin's settings page. Newer servers redirect this address to its current place. */
export const SETTINGS_HREF = `#/serverConfiguration/plugins/${PLUGIN_ID}`

export interface AppInfo {
  index: number
  /** Stays the same only as long as the app leads to the same place in the same way. */
  id: string
  /** The same, but only for the place. For what the browser remembers. */
  addressId: string
  name: string
  appPath?: string
}

export type AppStatus =
  | { index: number; id: string; online: true }
  | { index: number; id: string; online: false; reason: FailureReason }

/**
 * Identifies an app in page addresses, so also in bookmarks. A path is a name
 * the user gave the app, and leads to whatever has that name. A position is not:
 * after a change of the order, an old bookmark must not open another app.
 */
export function appKey(app: AppInfo): string {
  return app.appPath ?? `_${String(app.index)}-${app.addressId}`
}

/** An app at its place. Changes when the place leads to another app. */
export function appRef(app: AppInfo): string {
  return `${appKey(app)} ${app.id}`
}

/** What stays the same when only the way to reach an app is changed. */
const lastingPart = (app: AppInfo): string => `${app.appPath ?? ''} ${app.addressId} `

const ALONE = ' alone'

/**
 * For a browser that remembers an app: it can be anywhere in the list later.
 * Also says whether it was the only one with its name in links and address.
 */
export function toRemember(apps: AppInfo[], app: AppInfo): string {
  const similar = apps.filter((other) => lastingPart(other) === lastingPart(app))
  return `${lastingPart(app)}${app.id}${similar.length === 1 ? ALONE : ''}`
}

/**
 * The apps that can be the remembered one. If there is more than one, nobody can
 * tell which it is.
 */
export function remembered(apps: AppInfo[], memory: string | null): AppInfo[] {
  if (memory === null) return []
  const isAlone = memory.endsWith(ALONE)
  const identity = isAlone ? memory.slice(0, -ALONE.length) : memory
  const same = apps.filter((app) => `${lastingPart(app)}${app.id}` === identity)
  // After a change of the way to reach it. But when there were similar ones, it
  // can also have been removed, and one of those must not take its place.
  if (same.length > 0 || !isAlone) return same
  return apps.filter((app) => identity.startsWith(lastingPart(app)))
}

/** Leads to this app only, even when another one has taken its place by now. */
export function appUrl(app: AppInfo): string {
  return `${PLUGIN_PATH}/open/${app.id}/${app.appPath ?? String(app.index)}`
}

/** The server answered, but does not let this user in. */
export class NotAllowedError extends Error {}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${PLUGIN_PATH}${path}`, signal ? { signal } : {})
  if (response.status === 401 || response.status === 403) throw new NotAllowedError()
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
  return (await response.json()) as T
}

export function fetchApps(signal?: AbortSignal): Promise<AppInfo[]> {
  return getJson<AppInfo[]>('/apps', signal)
}

export function fetchStatus(signal: AbortSignal): Promise<AppStatus[]> {
  return getJson<AppStatus[]>('/status', signal)
}
