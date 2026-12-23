import React from 'react'
import { appKey, appUrl, type AppInfo } from './api'
import { AppBadge, Icon } from './icons'
import { AppLink } from './AppLink'

interface AppBarProps {
  apps: AppInfo[]
  current: AppInfo
  fullScreen: boolean
  opensFirst: boolean
  onHome: () => void
  onOpen: (key: string) => void
  onReload: () => void
  onToggleFullScreen: () => void
  /** Not given for an app that cannot be recognised later. */
  onToggleOpensFirst?: () => void
  onSetup: () => void
}

/** Always on screen, except in full screen mode: switches between apps. */
export const AppBar: React.FC<AppBarProps> = (props) => {
  const { apps, current, fullScreen } = props
  const currentTab = React.useRef<HTMLSpanElement>(null)

  React.useEffect(() => {
    // Not available in every embedded browser.
    currentTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [current])

  const fullScreenLabel = fullScreen ? 'Exit full screen' : 'Full screen'
  return (
    <div className="ewp-bar">
      <button type="button" className="ewp-button" onClick={props.onHome}>
        <Icon name="apps" />
        Apps
      </button>
      <nav className="ewp-tabs" aria-label="Switch app">
        {apps.map((app) => (
          <span key={appKey(app)} ref={app === current ? currentTab : undefined}>
            <AppLink
              className="ewp-tab"
              app={app}
              onOpen={props.onOpen}
              aria-current={app === current ? 'page' : undefined}
              data-focus={app === current ? '' : undefined}
            >
              <AppBadge name={app.name} icon={app.icon} />
              {app.name}
            </AppLink>
          </span>
        ))}
      </nav>
      <button
        type="button"
        className="ewp-button"
        onClick={props.onToggleFullScreen}
        aria-label={fullScreenLabel}
        title={fullScreenLabel}
      >
        <Icon name={fullScreen ? 'exitFullScreen' : 'fullScreen'} />
        <span className="ewp-wide">{fullScreenLabel}</span>
      </button>
      <AppMenu {...props} />
    </div>
  )
}

const AppMenu: React.FC<AppBarProps> = (props) => {
  const { current, opensFirst, onReload, onToggleOpensFirst, onSetup } = props
  const [open, setOpen] = React.useState(false)
  const anchor = React.useRef<HTMLDivElement>(null)
  const button = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    const closeOutside = (event: Event): void => {
      if (!anchor.current?.contains(event.target as Node)) close()
    }
    document.addEventListener('pointerdown', closeOutside)
    // A tap inside the app never reaches this document, but takes the focus away.
    window.addEventListener('blur', close)
    anchor.current?.querySelector<HTMLElement>('.ewp-item')?.focus()
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('blur', close)
    }
  }, [open])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!open) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      setOpen(false)
      button.current?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(anchor.current?.querySelectorAll<HTMLElement>('.ewp-item') ?? [])
    const step = event.key === 'ArrowDown' ? 1 : -1
    const from = items.indexOf(document.activeElement as HTMLElement)
    items[(from + step + items.length) % items.length]?.focus()
  }

  const choose = (action: () => void) => () => {
    setOpen(false)
    button.current?.focus()
    action()
  }

  return (
    <div className="ewp-menu-anchor" ref={anchor} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className="ewp-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More for ${current.name}`}
        title="More"
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div className="ewp-menu" role="menu" aria-label={current.name}>
          <button type="button" role="menuitem" className="ewp-item" onClick={choose(onReload)}>
            Reload this app
          </button>
          {/* The plugin wants to know where this comes from (see isFromHere). */}
          {/* eslint-disable-next-line react/jsx-no-target-blank */}
          <a
            role="menuitem"
            className="ewp-item"
            href={appUrl(current)}
            target="_blank"
            rel="noopener"
            referrerPolicy="same-origin"
            onClick={() => setOpen(false)}
          >
            Open in a new browser tab
          </a>
          {onToggleOpensFirst && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={opensFirst}
              className="ewp-item"
              onClick={choose(onToggleOpensFirst)}
            >
              Show this app first
              {opensFirst && <Icon name="check" />}
            </button>
          )}
          <button type="button" role="menuitem" className="ewp-item" onClick={choose(onSetup)}>
            Add or change apps
          </button>
        </div>
      )}
    </div>
  )
}
