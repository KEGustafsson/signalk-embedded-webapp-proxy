import React from 'react'
import { readLastMode, readNight, saveLastMode, saveNight } from './preferences'

const MODE_URL = '/signalk/v1/api/vessels/self/environment/mode/value'
const MODE_INTERVAL_MS = 60_000

/**
 * Whether Signal K says it is night. Until it has answered, and whenever it does
 * not, the last answer counts: a bright screen at night is worse than a dark one
 * by day.
 */
function useSignalKNight(): { night: boolean; isKnown: boolean } {
  const [night, setNight] = React.useState(readLastMode)
  const [isKnown, setIsKnown] = React.useState(false)
  React.useEffect(() => {
    const controller = new AbortController()
    const learn = (isNight: boolean): void => {
      saveLastMode(isNight)
      setNight(isNight)
      setIsKnown(true)
    }
    const update = async (): Promise<void> => {
      if (document.hidden) return
      try {
        const response = await fetch(MODE_URL, { signal: controller.signal })
        // Not found: this boat does not have a mode.
        if (!response.ok && response.status !== 404) return
        const mode: unknown = response.ok ? await response.json() : null
        if (!controller.signal.aborted) learn(mode === 'night')
      } catch {
        // No connection.
      }
    }
    void update()
    const onVisible = (): void => void update()
    const timer = setInterval(onVisible, MODE_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return { night, isKnown }
}

/** Dark colours at night. The user's own choice wins until Signal K comes to the same. */
export function useNight(): { night: boolean; toggleNight: () => void } {
  const automatic = useSignalKNight()
  const [chosen, setChosen] = React.useState(readNight)

  const choose = React.useCallback((next: boolean | null) => {
    setChosen(next)
    saveNight(next)
  }, [])

  React.useEffect(() => {
    // From here on, the colours follow Signal K again.
    if (automatic.isKnown && chosen === automatic.night) choose(null)
  }, [automatic.isKnown, automatic.night, chosen, choose])

  const night = chosen ?? automatic.night
  return { night, toggleNight: () => choose(!night) }
}
