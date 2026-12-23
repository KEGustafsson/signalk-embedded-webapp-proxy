import React from 'react'
import { appKey, type AppInfo } from './api'
import { hrefFor } from './navigation'

interface AppLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  app: AppInfo
  onOpen: (key: string) => void
}

/** A real link, so an app can also be opened in a new browser tab the usual way. */
export const AppLink: React.FC<AppLinkProps> = ({ app, onOpen, ...rest }) => (
  <a
    {...rest}
    // The key of an app without a name of its own contains its identity.
    href={hrefFor(appKey(app), null, app.appPath && app.id)}
    onClick={(event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      onOpen(appKey(app))
    }}
  />
)
