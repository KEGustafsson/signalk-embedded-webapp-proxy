/** Preferences of this browser. Losing them is harmless, so failures are ignored. */

const PREFIX = 'signalk-embedded-webapp-proxy.'

function read(name: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + name)
  } catch {
    return null // storage is blocked
  }
}

function write(name: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(PREFIX + name)
    else window.localStorage.setItem(PREFIX + name, value)
  } catch {
    // storage is blocked or full
  }
}

/** Whether it was night when Signal K last said so. */
export const readLastMode = (): boolean => read('mode') === 'night'
export const saveLastMode = (isNight: boolean): void => write('mode', isNight ? 'night' : null)

/** The user wants to see an app first, but it is not clear any more which one. */
export const UNCLEAR = '?'

/** Identity (see appIdentity) of the app to show when the panel opens, instead of the list of apps. */
export const readFirstApp = (): string | null => read('firstApp')
export const saveFirstApp = (key: string | null): void => write('firstApp', key)

/** Night colours always on or off, or null to follow Signal K. */
export function readNight(): boolean | null {
  const value = read('night')
  return value === null ? null : value === 'on'
}
export const saveNight = (night: boolean | null): void =>
  write('night', night === null ? null : night ? 'on' : 'off')

export const MIN_SHARE = 20
export const MAX_SHARE = 80

export const clampShare = (share: number): number =>
  Math.min(MAX_SHARE, Math.max(MIN_SHARE, Math.round(share)))

/** How much room the first of two apps gets, in percent. */
export function readShare(): number {
  const share = Number(read('share') ?? NaN)
  return Number.isFinite(share) ? clampShare(share) : 50
}
export const saveShare = (share: number): void => write('share', String(share))
