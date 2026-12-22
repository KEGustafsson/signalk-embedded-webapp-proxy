/**
 * Why an app could not be reached, and how to say so in plain language.
 * Used by the server (error page) and by the panel (app tiles).
 */

export type FailureReason =
  | 'refused' // the host answered, but nothing listens on that port
  | 'not-found' // the host name does not resolve
  | 'timeout' // no answer in time: switched off, or on another network
  | 'certificate' // TLS certificate not trusted
  | 'protocol' // https:// address, but the app speaks plain http
  | 'closed' // connected, but the app hung up before answering
  | 'no-page' // the app answers, but has nothing at this address
  | 'unknown'

export interface FailureText {
  /** A few words, for an app tile. */
  short: string
  /** What happened, as a full sentence. */
  message: string
  /** What to do about it, most likely fix first. */
  advice: string[]
}

export const FAILURE_TEXT: Record<FailureReason, FailureText> = {
  refused: {
    short: 'Not running',
    message: 'The device answered, but no app is running at this address.',
    advice: [
      'Start the app. It opens here by itself as soon as it is ready.',
      'If it is already running, check the port number in the app’s address.',
    ],
  },
  'not-found': {
    short: 'Address not found',
    message: 'There is no device with this name on the network.',
    advice: [
      'Check the spelling of the app’s address.',
      'Try the device’s IP address instead of its name, for example 192.168.1.10.',
    ],
  },
  timeout: {
    short: 'Not answering',
    message: 'The device did not answer. It may be switched off or on another network.',
    advice: [
      'Check that the device is switched on and connected to the network.',
      'Check that the app’s address is still correct. Devices can get a new IP address after a restart.',
    ],
  },
  certificate: {
    short: 'Certificate not trusted',
    message:
      'The app uses a security certificate that cannot be verified. This is normal for apps on your own network.',
    advice: ['If this is your own app, turn on “Trust the app’s own certificate” in its settings.'],
  },
  protocol: {
    short: 'Address needs http://',
    message:
      'The app’s address starts with https://, but the app does not use a secure connection.',
    advice: ['Change https:// to http:// in the app’s address.'],
  },
  closed: {
    short: 'Connection dropped',
    message: 'The app closed the connection without answering.',
    advice: [
      'If the app has just been started, wait a moment. It opens here by itself.',
      'If the app needs a secure connection, change http:// to https:// in its address.',
    ],
  },
  'no-page': {
    short: 'Page not found',
    message: 'The app is running, but it has no page at this address.',
    advice: ['Check the last part of the app’s address, after the port number.'],
  },
  unknown: {
    short: 'Not available',
    message: 'The app could not be opened.',
    advice: ['Check that the app is running and that its address is correct.'],
  },
}
