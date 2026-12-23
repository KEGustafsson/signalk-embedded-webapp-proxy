import React from 'react'
import { FAILURE_TEXT } from '../shared/failure'
import { appIdentity, appKey, type AppInfo, type AppStatus } from './api'
import { AppBadge, Icon } from './icons'
import { AppLink } from './AppLink'
import { statusKey } from './status'

const StatusLine: React.FC<{ status: AppStatus | undefined }> = ({ status }) => {
  if (!status) return <span className="ewp-tile-status">Checking…</span>
  if (status.online) return <span className="ewp-tile-status ewp-online">Ready</span>
  return <span className="ewp-tile-status ewp-offline">{FAILURE_TEXT[status.reason].short}</span>
}

/** Explains why the app that was open is gone. */
export const ClosedMessage: React.FC<{ name: string }> = ({ name }) => (
  <p className="ewp-message" role="status">
    {name} was closed because it was changed or removed in the settings.
  </p>
)

interface HomeProps {
  apps: AppInfo[]
  /** By statusKey. Apps that have not been checked yet are missing. */
  status: Map<string, AppStatus>
  /** Name of an app that was closed because its settings were changed. */
  closed: string | null
  /** Set when it is not clear any more which app should open first. */
  onForgetFirst: (() => void) | undefined
  onOpen: (key: string) => void
  onSetup: () => void
  night: boolean
  onToggleNight: () => void
  /** Set while the panel fills the screen. */
  onExitFullScreen: (() => void) | undefined
}

/** The list of apps. */
export const Home: React.FC<HomeProps> = ({
  apps,
  status,
  closed,
  onForgetFirst,
  onOpen,
  onSetup,
  night,
  onToggleNight,
  onExitFullScreen,
}) => {
  return (
    <div className="ewp-home">
      <div className="ewp-home-head">
        <h1 className="ewp-title" tabIndex={-1} data-focus>
          Apps
        </h1>
        {onExitFullScreen && (
          <button type="button" className="ewp-button" onClick={onExitFullScreen}>
            <Icon name="exitFullScreen" />
            Exit full screen
          </button>
        )}
        <button type="button" className="ewp-button" aria-pressed={night} onClick={onToggleNight}>
          <Icon name="night" />
          Night colours
        </button>
        <button type="button" className="ewp-button" onClick={onSetup}>
          <Icon name="settings" />
          Add or change apps
        </button>
      </div>
      {closed !== null && <ClosedMessage name={closed} />}
      {onForgetFirst && (
        <div className="ewp-message" role="status">
          <p>
            The app that you wanted to see first is not certain any more, because the settings were
            changed. To choose one, open it and select “Show this app first” in its ⋮ menu.
            {new Set(apps.map(appIdentity)).size < apps.length &&
              ' This is not possible for two entries with the same settings.'}
          </p>
          <button type="button" className="ewp-button" onClick={onForgetFirst}>
            Do not show an app first
          </button>
        </div>
      )}
      <ul className="ewp-tiles">
        {apps.map((app) => (
          <li key={appKey(app)}>
            <AppLink className="ewp-tile" app={app} onOpen={onOpen}>
              <AppBadge name={app.name} icon={app.icon} />
              <span className="ewp-tile-text">
                <span className="ewp-tile-name">{app.name}</span>
                <StatusLine status={status.get(statusKey(app))} />
              </span>
            </AppLink>
          </li>
        ))}
      </ul>
    </div>
  )
}
