import React from 'react'
import { fetchStatus, type AppStatus } from './api'

const STATUS_INTERVAL_MS = 15_000

/** Keep asking which apps answer, while the list of apps is on screen. By id of the app. */
export function useStatus(active: boolean): Map<string, AppStatus> {
  const [status, setStatus] = React.useState(new Map<string, AppStatus>())
  React.useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const update = (): void => {
      if (document.hidden) return
      fetchStatus(controller.signal).then(
        (list) => setStatus(new Map(list.map((entry) => [entry.id, entry]))),
        () => undefined, // Keep the last known status. The next round may work.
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
