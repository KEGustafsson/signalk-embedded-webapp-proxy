import type { FailureReason } from './failure'

/** The plugin ignores any further apps, so that a broken configuration cannot use up all memory. */
export const MAX_APPS = 16

/** Settings worked out for an app, ready to be saved. */
export type FoundApp = {
  name: string
  url: string
  allowSelfSigned: boolean
  rewritePaths: boolean
}

export type InspectResult =
  | { ok: true; app: FoundApp }
  | { ok: false; reason: FailureReason | 'invalid' }
