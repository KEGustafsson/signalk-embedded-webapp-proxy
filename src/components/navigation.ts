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

const APP = 'app'
const BESIDE = 'with'
/** Only in links: which app was meant, in case its name belongs to another one by now. */
const MEANT = 'appId'

function read(name: string): string | null {
  const value = new URLSearchParams(window.location.search).get(name)
  // Newer servers redirect to an address that ends with a slash. No value has one.
  return value && value.replace(/\/$/, '')
}

/** Shown in place of an app. No app can have this key (see appKey). */
export const SETUP = '_setup'

export interface Place {
  /** Key of the open app, or null for the list of apps. */
  app: string | null
  /** Key of the app shown next to it. */
  beside: string | null
}

export function readPlace(): Place {
  const app = read(APP)
  return { app, beside: app === null ? null : read(BESIDE) }
}

/** The page address of a place. */
export function hrefFor(
  app: string | null,
  beside: string | null = null,
  meant: string | null = null,
): string {
  const params = new URLSearchParams(window.location.search)
  const set = (name: string, value: string | null): void => {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  set(APP, app)
  set(BESIDE, app === null ? null : beside)
  set(MEANT, meant)
  const query = params.toString()
  return `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
}

export interface Navigation extends Place {
  /** Identity of the app that a link to `app` was meant for, if it was opened by one. */
  meant: string | null
  /** Show an app, or the list of apps for null, with another one beside it if given. */
  open: (app: string | null, beside?: string | null) => void
  /** Show one app or the list, without adding a step for the Back button. */
  replace: (app: string | null) => void
  /** The app of a link is the one that was meant. From here on, only its name counts. */
  confirm: () => void
}

export function useNavigation(): Navigation {
  const [place, setPlace] = React.useState(readPlace)
  const [meant] = React.useState(() => read(MEANT))

  React.useEffect(() => {
    const update = (): void => setPlace(readPlace())
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])

  const open = React.useCallback((app: string | null, beside: string | null = null) => {
    const now = readPlace()
    if (app === now.app && beside === now.beside) return // Another step would make Back do nothing.
    window.history.pushState(window.history.state, '', hrefFor(app, beside))
    setPlace({ app, beside })
  }, [])

  const replace = React.useCallback((app: string | null) => {
    window.history.replaceState(window.history.state, '', hrefFor(app))
    setPlace({ app, beside: null })
  }, [])

  const confirm = React.useCallback(() => {
    // Not earlier: after a reload, the link has to be checked again. And not
    // later: bookmarks are for the name.
    if (read(MEANT) !== null) replace(readPlace().app)
  }, [replace])

  return { ...place, meant, open, replace, confirm }
}
