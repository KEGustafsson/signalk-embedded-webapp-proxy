import React from 'react'
import { appUrl, type AppInfo } from './api'

interface AppFrameProps {
  app: AppInfo
  /** Where the app is on screen, or null while it only runs in the background. */
  area: React.CSSProperties | null
  frameRef: React.Ref<HTMLIFrameElement>
}

/** One running app. It keeps running, and keeps its state, while it is not visible. */
export const AppFrame: React.FC<AppFrameProps> = ({ app, area, frameRef }) => {
  const [loaded, setLoaded] = React.useState(false)
  return (
    <div className="ewp-frame" hidden={!area} style={area ?? undefined}>
      {/* Behind the frame: an app is often usable long before its last image has loaded. */}
      {!loaded && (
        <div className="ewp-opening" role="status">
          <div className="ewp-spinner" />
          Opening {app.name}…
        </div>
      )}
      <iframe
        className={loaded ? 'ewp-loaded' : undefined}
        ref={frameRef}
        src={appUrl(app)}
        title={app.name}
        onLoad={() => setLoaded(true)}
        // allow-same-origin lets cookie/session auth work in proxied apps (e.g. Portainer).
        // Trade-off: proxied content runs at the SignalK admin origin. Only proxy trusted apps.
        // Without allow-modals, confirm() silently answers "no", so "Delete" buttons do nothing.
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups"
        allow="fullscreen; clipboard-read; clipboard-write"
        // For the plugin only (see isFromHere). It does not pass it on to the app.
        referrerPolicy="same-origin"
      />
    </div>
  )
}
