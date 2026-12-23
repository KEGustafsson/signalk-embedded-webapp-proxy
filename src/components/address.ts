import { readAddress, splitAddress } from '../shared/address'
import { entryUrl, type AppEntry } from './api'

/** The part of an address that tells apps apart. `localhost` is this device, like 127.0.0.1. */
export function origin(url: string): string {
  try {
    const { hostname, port, protocol } = new URL(url)
    const host = hostname === 'localhost' ? '127.0.0.1' : hostname
    return `${host}:${port || (protocol === 'https:' ? '443' : '80')}`
  } catch {
    return url // a webapp of this Signal K server, or not an address at all
  }
}

export function isSameDevice(a: string, b: string): boolean {
  const device = (url: string): string => origin(url).replace(/:\d+$/, '')
  return device(a) === device(b)
}

/** The address of an app with the page it opens first, like a person would type it. */
export function fullAddress(entry: AppEntry): string {
  const url = entryUrl(entry)
  if (typeof entry.startPage !== 'string' || entry.startPage === '') return url
  return `${url.replace(/\/+$/, '')}/${entry.startPage.replace(/^\/+/, '')}`
}

/**
 * What to save for an address when the app does not answer, so that its
 * settings cannot be worked out. Null for something that is not an address.
 */
export function uncheckedAddress(typed: string): { url: string; startPage?: string } | null {
  const address = typed.trim()
  if (address.startsWith('/')) return { url: address }
  const full = readAddress(address)[0]!
  try {
    const { protocol, hostname } = new URL(full)
    return /^https?:$/.test(protocol) && hostname ? splitAddress(full) : null
  } catch {
    return null
  }
}
