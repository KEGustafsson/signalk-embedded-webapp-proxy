import React from 'react'

// Without the panel, a parent that has no height of its own collapses to
// nothing or to its padding. A real box is higher, even on a small phone.
const MIN_HOST_HEIGHT = 100

/**
 * Height of the panel. Current servers give embedded panels a box that fits
 * between the admin page's header and footer. Older ones do not, and there the
 * panel takes the rest of the window. In full screen mode the panel is not in
 * its usual place, so it is measured again when that ends.
 */
export function usePanelHeight(
  root: React.RefObject<HTMLElement | null>,
  fullScreen: boolean,
): string {
  const [height, setHeight] = React.useState('100%')
  React.useLayoutEffect(() => {
    if (fullScreen) return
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
  }, [root, fullScreen])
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
  // The browser may grant full screen only after the user has already left it.
  const wanted = React.useRef(false)

  const change = React.useCallback((next: boolean) => {
    wanted.current = next
    setActive(next)
    if (!next && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined)
    }
  }, [])

  React.useEffect(() => {
    if (!active) return
    const onChange = (): void => {
      // Left with the browser's own control, such as the Escape key.
      if (!document.fullscreenElement) change(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') change(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [active, change])

  const toggle = React.useCallback(() => {
    change(!active)
    if (active) return
    root.current?.requestFullscreen?.().then(
      () => {
        if (!wanted.current) change(false)
      },
      () => undefined, // Not allowed. The panel still covers the whole page.
    )
  }, [active, change, root])

  return { active, toggle }
}

/** Whether a media query matches now, kept up to date. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = React.useState(() => window.matchMedia?.(query).matches ?? false)
  React.useEffect(() => {
    const list = window.matchMedia?.(query)
    const update = (): void => setMatches(list.matches)
    // Safari before version 14 has no addEventListener here. It keeps the first answer.
    list?.addEventListener?.('change', update)
    return () => list?.removeEventListener?.('change', update)
  }, [query])
  return matches
}
