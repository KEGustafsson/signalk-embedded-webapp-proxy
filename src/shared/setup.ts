import type { FailureReason } from './failure'

/** The plugin ignores any further apps, so that a broken configuration cannot use up all memory. */
export const MAX_APPS = 16

/** Settings worked out for an app, ready to be saved. */
export type FoundApp = {
  name: string
  url: string
  /** Page of the app to open first, relative to `url`. */
  startPage?: string
  allowSelfSigned: boolean
  rewritePaths: boolean
}

export type InspectResult =
  | { ok: true; app: FoundApp }
  /** `address` is the full address that failed in this way. */
  | { ok: false; reason: FailureReason | 'invalid'; address?: string }
