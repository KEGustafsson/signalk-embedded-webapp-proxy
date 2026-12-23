import React from 'react'

/** A signal for requests that nobody waits for any more once this screen is closed. */
export function useLifetime(): React.RefObject<AbortController> {
  const lifetime = React.useRef(new AbortController())
  React.useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])
  return lifetime
}
