import type { FailureReason } from '../shared/failure'
import type { FoundApp, InspectResult } from '../shared/setup'

export const PLUGIN_ID = 'signalk-embedded-webapp-proxy'
const PLUGIN_PATH = `/plugins/${PLUGIN_ID}`

export interface AppInfo {
  index: number
  /** Stays the same only as long as the app leads to the same place. */
  id: string
  name: string
  appPath?: string
  /** Set for a webapp of this Signal K server, which is opened without the proxy. */
  localPath?: string
  icon?: string
}

export type AppStatus =
  | { index: number; id: string; online: true }
  | { index: number; id: string; online: false; reason: FailureReason }

/** Identifies an app in page addresses and in saved preferences. */
export function appKey(app: AppInfo): string {
  return app.appPath ?? String(app.index)
}

export function appUrl(app: AppInfo): string {
  return app.localPath ?? `${PLUGIN_PATH}/proxy/${appKey(app)}/`
}

/** The server answered, but does not let this user in. */
export class NotAllowedError extends Error {}

async function readJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (response.status === 401 || response.status === 403) throw new NotAllowedError()
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
  return (await response.json()) as T
}

export function fetchApps(signal?: AbortSignal): Promise<AppInfo[]> {
  return readJson<AppInfo[]>(`${PLUGIN_PATH}/apps`, signal ? { signal } : {})
}

export function fetchStatus(signal: AbortSignal): Promise<AppStatus[]> {
  return readJson<AppStatus[]>(`${PLUGIN_PATH}/status`, { signal })
}

function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return readJson<T>(`${PLUGIN_PATH}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
}

/** Work out the settings of the app at an address. */
export function inspect(address: string): Promise<InspectResult> {
  return post<InspectResult>('/inspect', { address })
}

/** Look for apps on the device Signal K runs on. */
export function findApps(signal: AbortSignal): Promise<FoundApp[]> {
  return post<FoundApp[]>('/find', {}, signal)
}

/** An app in the plugin's settings. Fields this version does not know are kept. */
export interface AppEntry {
  name?: string
  url?: string
  appPath?: string
  allowSelfSigned?: boolean
  rewritePaths?: boolean
  timeout?: number
  icon?: string
  [other: string]: unknown
}

export function entryName(entry: AppEntry): string {
  return entry.name?.trim() || entry.url || 'App without a name'
}

interface PluginOptions {
  configuration?: { apps?: AppEntry[]; [other: string]: unknown }
  [other: string]: unknown
}

export async function loadEntries(signal?: AbortSignal): Promise<AppEntry[]> {
  const options = await readJson<PluginOptions>(`${PLUGIN_PATH}/config`, signal ? { signal } : {})
  return options.configuration?.apps ?? []
}

/** Save the apps. The server then restarts this plugin, and only this one. */
export async function saveEntries(apps: AppEntry[]): Promise<void> {
  // Read again, so that a switch changed elsewhere in the meantime is kept.
  const options = await readJson<PluginOptions>(`${PLUGIN_PATH}/config`, {})
  await post('/config', { ...options, configuration: { ...options.configuration, apps } })
}

// This plugin, and the page it is shown in.
const NOT_OFFERED = [PLUGIN_ID, '@signalk/server-admin-ui']

const RESTART_CHECKS = 10
const RESTART_CHECK_INTERVAL_MS = 300

/** The apps after a change. The server answers before the plugin has started again. */
export async function fetchAppsAfterSaving(saved: AppEntry[]): Promise<AppInfo[]> {
  for (let check = 1; ; check++) {
    const apps = await fetchApps()
    if (apps.length > 0 || saved.length === 0 || check === RESTART_CHECKS) return apps
    await new Promise((resolve) => setTimeout(resolve, RESTART_CHECK_INTERVAL_MS))
  }
}

/** The other webapps installed on this Signal K server. */
export async function fetchSignalKApps(signal: AbortSignal): Promise<AppEntry[]> {
  interface Webapp {
    name: string
    keywords?: string[]
    signalk?: { displayName?: string; appIcon?: string }
  }
  const list = await readJson<Webapp[]>('/skServer/webapps', { signal })
  return list
    .filter(
      (webapp) => webapp.keywords?.includes('signalk-webapp') && !NOT_OFFERED.includes(webapp.name),
    )
    .map(({ name, signalk }) => ({
      name: signalk?.displayName ?? name,
      url: `/${name}/`,
      ...(signalk?.appIcon ? { icon: `/${name}/${signalk.appIcon.replace(/^\.?\//, '')}` } : {}),
    }))
}
