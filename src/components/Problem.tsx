import React from 'react'
import { FAILURE_TEXT, type FailureReason } from '../shared/failure'

export type AddressProblem = {
  reason: FailureReason | 'invalid'
  /** The full address that failed. */
  address?: string
}

const INVALID = {
  message: 'This does not look like the address of an app.',
  advice: ['Type it as in a browser, for example 192.168.1.10:3000 or http://nas.local.'],
}

/** Why the app at an address cannot be used, and what to do about it. */
export const Problem: React.FC<{ reason: AddressProblem['reason'] }> = ({ reason }) => {
  const { message, advice } = reason === 'invalid' ? INVALID : FAILURE_TEXT[reason]
  return (
    <div className="ewp-message ewp-problem" role="alert">
      <p>{message}</p>
      <ul>
        {(reason === 'certificate' ? ['Trust it only if this is your own app.'] : advice).map(
          (line) => (
            <li key={line}>{line}</li>
          ),
        )}
      </ul>
    </div>
  )
}
