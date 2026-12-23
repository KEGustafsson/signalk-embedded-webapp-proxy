import { entryUrl, type AppEntry } from './api'

const MAX_LENGTH = 64
const LINK_NAME = /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/

export function isAppPathTaken(path: string, others: AppEntry[]): boolean {
  return others.some(
    (other) =>
      String(other.appPath ?? '')
        .trim()
        .toLowerCase() === path.toLowerCase(),
  )
}

/** Why a name cannot be used in links, or nothing. No name is fine. */
export function linkNameProblem(name: string, others: AppEntry[]): string {
  if (name === '') return ''
  if (!LINK_NAME.test(name)) return 'Use letters, digits and hyphens, and start with a letter.'
  return isAppPathTaken(name, others) ? 'Another app already uses this name.' : ''
}

/** Why the plugin leaves an app of the settings file out, or nothing. `before` are the apps before it. */
export function entryProblem(entry: AppEntry, before: AppEntry[]): string {
  const { appPath, timeout } = entry
  if (entryUrl(entry).trim() === '') return 'It has no address.'
  if (typeof appPath === 'string' && linkNameProblem(appPath.trim(), before)) {
    return 'Its name in links is not possible or used twice.'
  }
  const isLimit = timeout === undefined || (Number.isFinite(timeout) && timeout >= 0)
  return isLimit ? '' : 'Its longest wait for an answer is not a number.'
}

/** A short link name for an app, so its address survives changes to the list. */
export function suggestAppPath(name: string, others: AppEntry[]): string {
  const words = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // accents, so that "ä" becomes "a"
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, MAX_LENGTH - 4)
    .replace(/-+$/, '')
  const base = words || 'app'
  for (let count = 1; ; count++) {
    const path = count === 1 ? base : `${base}-${String(count)}`
    if (!isAppPathTaken(path, others)) return path
  }
}
