import React from 'react'
import { fetchApps, NotAllowedError, type AppInfo } from './api'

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
  /** Resolves when the list is up to date after saving the settings. */
  reloadAfterRestart: () => Promise<void>
} {
  const [apps, setApps] = React.useState<AppInfo[]>([])
  const [state, setState] = React.useState<LoadState>('loading')
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    const controller = new AbortController()
    const update = (): void => {
      if (document.hidden) return
      fetchApps(controller.signal).then(
        (list) => {
          // Keep the same list if nothing has changed, so that nothing is drawn again.
          setApps((known) => (JSON.stringify(known) === JSON.stringify(list) ? known : list))
          setState('ready')
        },
        (error: unknown) => {
          if (controller.signal.aborted) return
          // Once there is a list, keep it: the server may just be restarting.
          setState((now) => {
            if (now === 'ready') return now
            return error instanceof NotAllowedError ? 'not-allowed' : 'failed'
          })
        },
      )
    }
    update()
    const timer = setInterval(update, openApp === null ? INTERVAL_IN_LIST_MS : INTERVAL_IN_APP_MS)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [openApp, attempt])

  const retry = React.useCallback(() => {
    setState('loading')
    setAttempt((count) => count + 1)
  }, [])

  const reloadAfterRestart = React.useCallback(async () => {
    for (let check = 1; ; check++) {
      try {
        setApps(await fetchApps())
        return
      } catch (error) {
        if (check === RESTART_CHECKS) throw error
      }
      await new Promise((resolve) => setTimeout(resolve, RESTART_CHECK_INTERVAL_MS))
    }
  }, [])

  return { apps, state, retry, reloadAfterRestart }
}
