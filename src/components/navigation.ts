import React from 'react'

/**
 * The open app is part of the page address (`/admin/?app=grafana#/e/<module>`),
 * so the browser's Back button returns to the list of apps, a reload keeps the
 * app open, and an app can be bookmarked.
 *
 * It is not in the part after the `#`. That one belongs to the admin page. On
 * older servers, any change of it makes the admin page build the panel anew, and
 * every running app would start over.
 *
 * It stays in the address when the user leaves for another page of the admin UI,
 * and brings the app back when they return. Removing it there would break the
 * Back button of older servers, which only notices changes after the `#`.
 */

const PARAM = 'app'

/** Shown in place of an app. No app can have this key (see appKey). */
export const SETUP = '_setup'

export function readApp(): string | null {
  const key = new URLSearchParams(window.location.search).get(PARAM)
  // Newer servers redirect to an address that ends with a slash. No key has one.
  return key && key.replace(/\/$/, '')
}

/** The page address that shows an app, or the list of apps for null. */
export function hrefFor(key: string | null): string {
  const params = new URLSearchParams(window.location.search)
  if (key === null) params.delete(PARAM)
  else params.set(PARAM, key)
  const query = params.toString()
  return `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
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
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])

  const open = React.useCallback((key: string | null) => {
    if (key === readApp()) return // Another step here would make Back do nothing.
    window.history.pushState(window.history.state, '', hrefFor(key))
    setCurrent(key)
  }, [])

  const replace = React.useCallback((key: string | null) => {
    window.history.replaceState(window.history.state, '', hrefFor(key))
    setCurrent(key)
  }, [])

  return { current, open, replace }
}
