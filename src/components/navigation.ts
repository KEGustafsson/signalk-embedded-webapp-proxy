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
/** Only in links: which app was meant, in case its name belongs to another one by now. */
const MEANT = 'appId'

function read(name: string): string | null {
  const value = new URLSearchParams(window.location.search).get(name)
  // Newer servers redirect to an address that ends with a slash. No value has one.
  return value && value.replace(/\/$/, '')
}

/** Shown in place of an app. No app can have this key (see appKey). */
export const SETUP = '_setup'

export function readApp(): string | null {
  return read(PARAM)
}

/** The page address that shows an app, or the list of apps for null. */
export function hrefFor(key: string | null, meant?: string): string {
  const params = new URLSearchParams(window.location.search)
  if (key === null) params.delete(PARAM)
  else params.set(PARAM, key)
  if (meant === undefined) params.delete(MEANT)
  else params.set(MEANT, meant)
  const query = params.toString()
  return `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
}

export interface Navigation {
  current: string | null
  /** Identity of the app that a link to `current` was meant for, if it was opened by one. */
  meant: string | null
  /** Show an app, or the list of apps for null. */
  open: (key: string | null) => void
  /** The same, but without adding a step for the Back button. */
  replace: (key: string | null) => void
  /** The app of a link is the one that was meant. From here on, only its name counts. */
  confirm: () => void
}

export function useNavigation(): Navigation {
  const [current, setCurrent] = React.useState(readApp)
  const [meant] = React.useState(() => read(MEANT))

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

  const confirm = React.useCallback(() => {
    // Not earlier: after a reload, the link has to be checked again. And not
    // later: bookmarks are for the name.
    if (read(MEANT) !== null) replace(readApp())
  }, [replace])

  return { current, meant, open, replace, confirm }
}
