import type { FailureReason } from './failure'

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
