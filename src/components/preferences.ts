/** Preferences of this browser. Losing them is harmless, so failures are ignored. */

const FIRST_APP = 'signalk-embedded-webapp-proxy.firstApp'

/** Identity (see appIdentity) of the app to show when the panel opens, instead of the list of apps. */
export function readFirstApp(): string | null {
  try {
    return window.localStorage.getItem(FIRST_APP)
  } catch {
    return null // storage is blocked
  }
}

export function saveFirstApp(key: string | null): void {
  try {
    if (key === null) window.localStorage.removeItem(FIRST_APP)
    else window.localStorage.setItem(FIRST_APP, key)
  } catch {
    // storage is blocked or full
  }
}
