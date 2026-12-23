import type { FailureReason } from '../shared/failure'
import type { FoundApp, InspectResult } from '../shared/setup'

export const PLUGIN_ID = 'signalk-embedded-webapp-proxy'
const PLUGIN_PATH = `/plugins/${PLUGIN_ID}`

export interface AppInfo {
  index: number
  /** Stays the same only as long as the app leads to the same place in the same way. */
  id: string
  /** The same, but only for the place. For what the browser remembers. */
  addressId: string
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

/** Whether there is anything at a path of this Signal K server. */
async function isThere(path: string, signal: AbortSignal): Promise<boolean> {
  return (await fetch(path, { method: 'HEAD', signal })).status !== 404
}

export async function fetchStatus(apps: AppInfo[], signal: AbortSignal): Promise<AppStatus[]> {
  const list = await readJson<AppStatus[]>(`${PLUGIN_PATH}/status`, { signal })
  return Promise.all(
    list.map(async (status) => {
      // The plugin does not know whether a webapp of this server is still installed.
      const { index, id } = status
      const path = apps.find((app) => app.index === index && app.id === id)?.localPath
      if (path === undefined || (await isThere(path, signal))) return status
      return { index, id, online: false as const, reason: 'no-page' as const }
    }),
  )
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
export async function inspect(
  address: string,
  { trust, signal }: { trust: boolean; signal: AbortSignal },
): Promise<InspectResult> {
  const result = await post<InspectResult>('/inspect', { address, trust }, signal)
  if (!result.ok || !result.app.url.startsWith('/')) return result
  // A webapp of this Signal K server. Whether it exists is best seen from here.
  const { url } = result.app
  return (await isThere(url, signal)) ? result : { ok: false, reason: 'no-page', address: url }
}

/** Look for apps on the device Signal K runs on. */
export function findApps(signal: AbortSignal): Promise<FoundApp[]> {
  return post<FoundApp[]>('/find', {}, signal)
}

/** An app in the plugin's settings. Fields this version does not know are kept. */
export interface AppEntry {
  name?: string
  url?: string
  startPage?: string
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

const isSame = (a: AppEntry[], b: AppEntry[]): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Read the settings again, to keep the others and not to overwrite somebody's changes. */
async function loadUnchanged(loaded: AppEntry[]): Promise<PluginOptions> {
  const options = await loadOptions()
  if (!isSame(readEntries(options.configuration), loaded)) throw new ChangedElsewhereError()
  return options
}

/** Save the apps. The server then restarts this plugin, and only this one. */
export async function saveEntries(apps: AppEntry[], loaded: AppEntry[]): Promise<void> {
  const options = await loadUnchanged(loaded)
  await post('/config', { ...options, configuration: { ...options.configuration, apps } })
}

const SAVE_CHECKS = 10
const SAVE_CHECK_INTERVAL_MS = 300

/**
 * Save the apps with the function of the server's plugin settings page, so that
 * the page knows about it. The function does not say whether it worked.
 */
export async function saveEntriesWith(
  save: (configuration: object) => void,
  apps: AppEntry[],
  loaded: AppEntry[],
): Promise<void> {
  const { configuration } = await loadUnchanged(loaded)
  save({ ...configuration, apps })
  for (let check = 1; !isSame(await loadEntries().catch(() => loaded), apps); check++) {
    if (check === SAVE_CHECKS) throw new Error('The settings were not saved')
    await new Promise((resolve) => setTimeout(resolve, SAVE_CHECK_INTERVAL_MS))
  }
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
