import type { AppEntry } from './api'

const MAX_LENGTH = 64

export function isAppPathTaken(path: string, others: AppEntry[]): boolean {
  return others.some(
    (other) =>
      String(other.appPath ?? '')
        .trim()
        .toLowerCase() === path.toLowerCase(),
  )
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
