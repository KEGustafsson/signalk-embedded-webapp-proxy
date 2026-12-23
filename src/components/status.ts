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
    let latest = 0
    let shown = 0
    const update = (): void => {
      if (document.hidden) return
      const round = ++latest
      const show = (list: AppStatus[]): void => {
        // Over a slow connection, the next round can start before this one ends.
        if (controller.signal.aborted || round < shown) return
        shown = round
        setStatus(new Map(list.map((entry) => [statusKey(entry), entry])))
      }
      // Without an answer, nobody knows, for example while the plugin is
      // stopped. The next round may work.
      fetchStatus(latestApps.current, controller.signal).then(show, () => show([]))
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
