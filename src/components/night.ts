import React from 'react'
import { readNight, saveNight } from './preferences'

const MODE_URL = '/signalk/v1/api/vessels/self/environment/mode/value'
const MODE_INTERVAL_MS = 60_000

/** Whether Signal K says it is night. False if it does not know. */
function useSignalKNight(): boolean {
  const [night, setNight] = React.useState(false)
  React.useEffect(() => {
    const controller = new AbortController()
    const update = (): void => {
      if (document.hidden) return
      fetch(MODE_URL, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then(
          (mode: unknown) => setNight(mode === 'night'),
          () => undefined, // Keep the colours when the connection is lost.
        )
    }
    update()
    const timer = setInterval(update, MODE_INTERVAL_MS)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return night
}

/** Dark colours at night. The user's own choice wins until it matches Signal K again. */
export function useNight(): { night: boolean; toggleNight: () => void } {
  const automatic = useSignalKNight()
  const [chosen, setChosen] = React.useState(readNight)
  const night = chosen ?? automatic
  const toggleNight = (): void => {
    const next = !night === automatic ? null : !night
    setChosen(next)
    saveNight(next)
  }
  return { night, toggleNight }
}
