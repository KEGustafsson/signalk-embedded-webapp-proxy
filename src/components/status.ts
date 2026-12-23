import React from 'react'
import { fetchStatus, type AppInfo, type AppStatus } from './api'

const STATUS_INTERVAL_MS = 15_000

/** A status belongs to one entry of the list, and only as long as that leads to the same app. */
export function statusKey({ index, id }: { index: number; id: string }): string {
  return `${String(index)} ${id}`
}

/** Keep asking which apps answer, while the list of apps is on screen. By {@link statusKey}. */
export function useStatus(apps: AppInfo[], active: boolean): Map<string, AppStatus> {
  const latestApps = React.useRef(apps)
  latestApps.current = apps
  const [status, setStatus] = React.useState(new Map<string, AppStatus>())
  React.useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const update = (): void => {
      if (document.hidden) return
      fetchStatus(latestApps.current, controller.signal).then(
        (list) => setStatus(new Map(list.map((entry) => [statusKey(entry), entry]))),
        () => {
          // Nobody knows, for example while the plugin is stopped. The next
          // round may work.
          if (!controller.signal.aborted) setStatus(new Map())
        },
      )
    }
    update()
    const timer = setInterval(update, STATUS_INTERVAL_MS)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [active])
  return status
}
