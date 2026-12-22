import React from 'react'

// Below this, the admin page did not give the panel a height of its own.
const MIN_HOST_HEIGHT = 240

/**
 * Height of the panel. Current servers give embedded panels a box that fits
 * between the admin page's header and footer. Older ones do not, and there the
 * panel takes the rest of the window.
 */
export function usePanelHeight(root: React.RefObject<HTMLElement | null>): string {
  const [height, setHeight] = React.useState('100%')
  React.useLayoutEffect(() => {
    const update = (): void => {
      const element = root.current
      const host = element?.parentElement
      if (!element || !host) return
      // An unsized parent is as high as its content, so measure it without the panel.
      const previous = element.style.height
      element.style.height = '0'
      const hostHeight = host.clientHeight
      const top = element.getBoundingClientRect().top
      element.style.height = previous
      setHeight(
        hostHeight >= MIN_HOST_HEIGHT ? '100%' : `calc(100vh - ${String(Math.max(0, top))}px)`,
      )
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [root])
  return height
}

export interface FullScreen {
  active: boolean
  toggle: () => void
}

/**
 * Let the panel cover the whole page and, where the browser allows it, the
 * whole screen. Browsers without the Fullscreen API (iPhone) still get the
 * whole page.
 */
export function useFullScreen(root: React.RefObject<HTMLElement | null>): FullScreen {
  const [active, setActive] = React.useState(false)

  React.useEffect(() => {
    if (!active) return
    const onChange = (): void => {
      // Left with the browser's own control, such as the Escape key.
      if (!document.fullscreenElement) setActive(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setActive(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [active])

  const toggle = React.useCallback(() => {
    if (active) {
      setActive(false)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
      return
    }
    setActive(true)
    void root.current?.requestFullscreen?.().catch(() => undefined)
  }, [active, root])

  return { active, toggle }
}
