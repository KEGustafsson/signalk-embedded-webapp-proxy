import React from 'react'
import { appKey, fetchApps, NotAllowedError, type AppInfo } from './api'

// How often the list is read again, in case somebody changes the settings on
// another device. The list of apps also shows it, so it is read more often there.
const INTERVAL_IN_LIST_MS = 15_000
const INTERVAL_IN_APP_MS = 60_000

// How long the plugin may take to start again after its settings were saved.
const RESTART_CHECKS = 10
const RESTART_CHECK_INTERVAL_MS = 300

export type LoadState = 'loading' | 'ready' | 'failed' | 'not-allowed'

/**
 * The configured apps, kept up to date. They are also read again whenever an
 * app is opened or closed, so that a changed app is noticed right away.
 */
export function useApps(openApp: string | null): {
  apps: AppInfo[]
  state: LoadState
  retry: () => void
  /** The list is known, but the login to Signal K has expired since. */
  loginExpired: boolean
  /** Reads the list again. Resolves to why not if that is not possible right now. */
  refresh: () => Promise<AppInfo[] | 'failed' | 'not-allowed' | 'outdated'>
  /** Resolves when the list is up to date after saving the settings. */
  reloadAfterRestart: () => Promise<void>
} {
  const [apps, setApps] = React.useState<AppInfo[]>([])
  const [state, setState] = React.useState<LoadState>('loading')
  const [loginExpired, setLoginExpired] = React.useState(false)
  const [attempt, setAttempt] = React.useState(0)
  const latest = React.useRef(0)

  const load = React.useCallback(async (signal?: AbortSignal) => {
    const request = ++latest.current
    // A slow answer must not bring back an older list or problem.
    const isOutdated = (): boolean => request !== latest.current || signal?.aborted === true
    try {
      const list = await fetchApps(signal)
      if (isOutdated()) return 'outdated'
      // Keep the same list if nothing has changed, so that nothing is drawn again.
      setApps((known) => (JSON.stringify(known) === JSON.stringify(list) ? known : list))
      // In this order: older versions of React draw the panel after each one.
      setLoginExpired(false)
      setState('ready')
      return list
    } catch (error) {
      if (isOutdated()) return 'outdated'
      const problem = error instanceof NotAllowedError ? 'not-allowed' : 'failed'
      // Once there is a list, keep it: the server may just be restarting.
      setState((now) => (now === 'ready' ? now : problem))
      // Only an answer with the list shows that the login is valid again.
      if (problem === 'not-allowed') setLoginExpired(true)
      return problem
    }
  }, [])

  React.useEffect(() => {
    const controller = new AbortController()
    const update = (): void => {
      if (!document.hidden) void load(controller.signal)
    }
    update()
    const timer = setInterval(update, openApp === null ? INTERVAL_IN_LIST_MS : INTERVAL_IN_APP_MS)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [openApp, attempt, load])

  const retry = React.useCallback(() => {
    setState('loading')
    setAttempt((count) => count + 1)
  }, [])

  const refresh = React.useCallback(() => load(), [load])

  const reloadAfterRestart = React.useCallback(async () => {
    // If the plugin takes longer, the list is brought up to date later.
    for (let check = 1; check <= RESTART_CHECKS && !Array.isArray(await load()); check++) {
      await new Promise((resolve) => setTimeout(resolve, RESTART_CHECK_INTERVAL_MS))
    }
  }, [load])

  return {
    apps,
    state,
    loginExpired: loginExpired && state === 'ready',
    retry,
    refresh,
    reloadAfterRestart,
  }
}

/**
 * The app at a place in the list, for as long as it stays the same app. If the
 * settings are changed so that the place leads somewhere else, or nowhere, the
 * app is `gone`. The new one must be opened by the user, not by itself.
 * `meant` is the identity of the app at the start, if it is known.
 */
export function useOpenApp(
  apps: AppInfo[],
  key: string | null,
  isReady: boolean,
  meant: string | null,
): { app: AppInfo | undefined; gone: AppInfo | null } {
  const [opened, setOpened] = React.useState<AppInfo | null>(() =>
    key !== null && meant !== null
      ? { index: -1, id: meant, addressId: '', name: 'The app', appPath: key }
      : null,
  )
  const found = apps.find((app) => appKey(app) === key)
  const isGone = isReady && opened !== null && appKey(opened) === key && found?.id !== opened.id
  React.useEffect(() => {
    if (isReady && !isGone) setOpened(found ?? null)
  }, [found, isReady, isGone])
  // Older versions of React show the list for a moment before it counts as ready.
  if (!isReady) return { app: undefined, gone: null }
  return isGone ? { app: undefined, gone: opened } : { app: found, gone: null }
}
