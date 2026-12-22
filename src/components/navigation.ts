import React from 'react'

/**
 * The open app is part of the page address (`#/e/<module>?app=grafana`), so
 * the browser's Back button returns to the list of apps, a reload keeps the
 * app open, and an app can be bookmarked.
 */

const APP = 'app'
const BESIDE = 'with'

/** Shown in place of an app. No app can have this key: they start with a letter or digit. */
export const SETUP = '_setup'

export interface Place {
  /** Key of the open app, or null for the list of apps. */
  app: string | null
  /** Key of the app shown next to it. */
  beside: string | null
}

function splitHash(): { path: string; params: URLSearchParams } {
  const [path = '', query = ''] = window.location.hash.split('?', 2)
  return { path, params: new URLSearchParams(query) }
}

export function readPlace(): Place {
  const { params } = splitHash()
  const app = params.get(APP)
  return { app, beside: app === null ? null : params.get(BESIDE) }
}

/** The page address of a place. */
export function hrefFor(app: string | null, beside: string | null = null): string {
  const { path, params } = splitHash()
  const set = (name: string, value: string | null): void => {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  set(APP, app)
  set(BESIDE, app === null ? null : beside)
  const query = params.toString()
  return `${path || '#'}${query ? `?${query}` : ''}`
}

export interface Navigation extends Place {
  /** Show an app, or the list of apps for null, with another one beside it if given. */
  open: (app: string | null, beside?: string | null) => void
  /** Show one app or the list, without adding a step for the Back button. */
  replace: (app: string | null) => void
}

export function useNavigation(): Navigation {
  const [place, setPlace] = React.useState(readPlace)

  React.useEffect(() => {
    const update = (): void => setPlace(readPlace())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  const open = React.useCallback((app: string | null, beside: string | null = null) => {
    const now = readPlace()
    if (app === now.app && beside === now.beside) return // Another step would make Back do nothing.
    // Not `location.hash = …`: on older servers the admin page would then build
    // the panel anew, and every running app would start over.
    window.history.pushState(window.history.state, '', hrefFor(app, beside))
    setPlace({ app, beside })
  }, [])

  const replace = React.useCallback((app: string | null) => {
    window.history.replaceState(window.history.state, '', hrefFor(app))
    setPlace({ app, beside: null })
  }, [])

  return { ...place, open, replace }
}
