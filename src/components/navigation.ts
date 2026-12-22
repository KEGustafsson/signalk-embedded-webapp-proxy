import React from 'react'

/**
 * The open app is part of the page address (`#/e/<module>?app=grafana`), so
 * the browser's Back button returns to the list of apps, a reload keeps the
 * app open, and an app can be bookmarked.
 */

const PARAM = 'app'

/** Shown in place of an app. No app can have this key: they start with a letter or digit. */
export const SETUP = '_setup'

function splitHash(): { path: string; params: URLSearchParams } {
  const [path = '', query = ''] = window.location.hash.split('?', 2)
  return { path, params: new URLSearchParams(query) }
}

export function readApp(): string | null {
  return splitHash().params.get(PARAM)
}

/** The page address that shows an app, or the list of apps for null. */
export function hrefFor(key: string | null): string {
  const { path, params } = splitHash()
  if (key === null) params.delete(PARAM)
  else params.set(PARAM, key)
  const query = params.toString()
  return `${path || '#'}${query ? `?${query}` : ''}`
}

export interface Navigation {
  current: string | null
  /** Show an app, or the list of apps for null. */
  open: (key: string | null) => void
  /** The same, but without adding a step for the Back button. */
  replace: (key: string | null) => void
}

export function useNavigation(): Navigation {
  const [current, setCurrent] = React.useState(readApp)

  React.useEffect(() => {
    const update = (): void => setCurrent(readApp())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  const open = React.useCallback((key: string | null) => {
    if (key === readApp()) return // Another step here would make Back do nothing.
    // Not `location.hash = …`: on older servers the admin page would then build
    // the panel anew, and every running app would start over.
    window.history.pushState(window.history.state, '', hrefFor(key))
    setCurrent(key)
  }, [])

  const replace = React.useCallback((key: string | null) => {
    window.history.replaceState(window.history.state, '', hrefFor(key))
    setCurrent(key)
  }, [])

  return { current, open, replace }
}
