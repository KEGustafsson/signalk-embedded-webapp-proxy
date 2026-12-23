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

/** Only in the steps of the Back button: which app was open, for the same reason. */
const OPENED = 'ewpApp'

function read(name: string): string | null {
  const value = new URLSearchParams(window.location.search).get(name)
  // Newer servers redirect to an address that ends with a slash. No value has one.
  return value && value.replace(/\/$/, '')
}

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
  /** Identity of the app that a link or a step back to `current` is meant for, if known. */
  meant: string | null
  /** Show an app, or the list of apps for null. */
  open: (key: string | null) => void
  /** The same, but without adding a step for the Back button. */
  replace: (key: string | null) => void
  /** The app that is open is the one that was meant. In the address, only its name counts now. */
  confirm: (id: string) => void
}

function stateFor(opened?: string): Record<string, unknown> {
  // The admin page keeps something of its own there.
  return { ...(window.history.state as Record<string, unknown> | null), [OPENED]: opened }
}

function openedBefore(): string | null {
  return (window.history.state as Record<string, string> | null)?.[OPENED] ?? null
}

/** The user has been on another page of the admin UI. Not after a reload: that is by name. */
let isBack = false

export function useNavigation(): Navigation {
  // In one state: older versions of React draw the panel after each change.
  const [place, setPlace] = React.useState(() => ({
    current: readApp(),
    meant: read(MEANT) ?? (isBack ? openedBefore() : null),
  }))

  React.useEffect(() => {
    const update = (): void => setPlace({ current: readApp(), meant: openedBefore() })
    window.addEventListener('popstate', update)
    return () => {
      isBack = true
      window.removeEventListener('popstate', update)
    }
  }, [])

  const open = React.useCallback((key: string | null) => {
    if (key === readApp()) return // Another step here would make Back do nothing.
    window.history.pushState(stateFor(), '', hrefFor(key))
    setPlace({ current: key, meant: null })
  }, [])

  const replace = React.useCallback((key: string | null) => {
    window.history.replaceState(stateFor(), '', hrefFor(key))
    setPlace({ current: key, meant: null })
  }, [])

  const confirm = React.useCallback((id: string) => {
    // Not earlier: after a reload, the link has to be checked again. And not
    // later: bookmarks are for the name.
    if (read(MEANT) === null && openedBefore() === id) return
    window.history.replaceState(stateFor(id), '', hrefFor(readApp()))
  }, [])

  return { ...place, open, replace, confirm }
}
