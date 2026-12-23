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

/**
 * Identifies an app in page addresses, so also in bookmarks. A path is a name
 * the user gave the app, and leads to whatever has that name. A position is not:
 * after a change of the order, an old bookmark must not open another app.
 */
export function appKey(app: AppInfo): string {
  return app.appPath ?? `_${String(app.index)}-${app.id}`
}

/** An app at its place. Changes when the place leads to another app. */
export function appRef(app: AppInfo): string {
  return `${appKey(app)} ${app.id}`
}

/** Finds an app again wherever it is in the list, but not another one in its place. */
export function appIdentity(app: AppInfo): string {
  return `${app.appPath ?? ''} ${app.id}`
}

/** Leads to this app only, even when another one has taken its place by now. */
export function appUrl(app: AppInfo): string {
  return app.localPath ?? `${PLUGIN_PATH}/open/${app.id}/${app.appPath ?? String(app.index)}`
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
  return (
    (typeof entry.name === 'string' && entry.name.trim()) || entryUrl(entry) || 'App without a name'
  )
}

export function entryUrl(entry: AppEntry): string {
  return typeof entry.url === 'string' ? entry.url : ''
}

/** The apps in the plugin's settings. */
export function readEntries(configuration: unknown): AppEntry[] {
  const apps = (configuration as { apps?: unknown } | null | undefined)?.apps
  // Something that is not an app keeps its place, so that the others keep theirs.
  return Array.isArray(apps)
    ? apps.map((entry: unknown) => (typeof entry === 'object' && entry ? (entry as AppEntry) : {}))
    : []
}

interface PluginOptions {
  configuration?: Record<string, unknown>
  [other: string]: unknown
}

function loadOptions(signal?: AbortSignal): Promise<PluginOptions> {
  return readJson<PluginOptions>(`${PLUGIN_PATH}/config`, signal ? { signal } : {})
}

export async function loadEntries(signal?: AbortSignal): Promise<AppEntry[]> {
  return readEntries((await loadOptions(signal)).configuration)
}

/** Somebody else has changed the apps since they were loaded. */
export class ChangedElsewhereError extends Error {}

/** Save the apps. The server then restarts this plugin, and only this one. */
export async function saveEntries(apps: AppEntry[], loaded: AppEntry[]): Promise<void> {
  // Read again, to keep other settings and not to overwrite somebody's changes.
  const options = await loadOptions()
  if (JSON.stringify(readEntries(options.configuration)) !== JSON.stringify(loaded)) {
    throw new ChangedElsewhereError()
  }
  await post('/config', { ...options, configuration: { ...options.configuration, apps } })
}

// This plugin, and the page it is shown in.
const NOT_OFFERED = [PLUGIN_ID, '@signalk/server-admin-ui']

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
