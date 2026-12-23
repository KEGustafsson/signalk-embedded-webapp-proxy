import React from 'react'
import { AppBar } from './AppBar'
import { AppFrame } from './AppFrame'
import {
  appIdentity,
  appKey,
  appRef,
  appUrl,
  loadEntries,
  saveEntries,
  type AppEntry,
  type AppInfo,
} from './api'
import { useApps, useOpenApp } from './apps'
import { ClosedMessage, Home } from './Home'
import { Icon } from './icons'
import { useFullScreen, usePanelHeight } from './layout'
import { readApp, SETUP, useNavigation } from './navigation'
import { readFirstApp, saveFirstApp } from './preferences'
import { Setup } from './Setup'
import { useStatus } from './status'
import { STYLES } from './styles'

// Apps that keep running in the background, so that switching back is instant
// and nothing typed is lost. Each one costs memory, so there is a limit.
const MAX_RUNNING_APPS = 3

const Note: React.FC<{ title: string; children: React.ReactNode; alert?: boolean }> = ({
  title,
  children,
  alert,
}) => (
  <div className="ewp-note" role={alert ? 'alert' : undefined}>
    <h2 tabIndex={-1} data-focus>
      {title}
    </h2>
    {children}
  </div>
)

const AppPanel: React.FC = () => {
  const root = React.useRef<HTMLDivElement>(null)
  const frames = React.useRef(new Map<string, HTMLIFrameElement>())
  const [running, setRunning] = React.useState<string[]>([])
  const [firstApp, setFirstApp] = React.useState(readFirstApp)
  const [barShown, setBarShown] = React.useState(false)
  const [closed, setClosed] = React.useState<string | null>(null)
  const { current: currentKey, meant, open, replace, confirm } = useNavigation()
  const fullScreen = useFullScreen(root)
  const height = usePanelHeight(root, fullScreen.active)

  const { apps, state, loginExpired, retry, refresh, reloadAfterRestart } = useApps(currentKey)

  React.useEffect(() => {
    if (state !== 'ready' || readApp() !== null) return
    const first = readFirstApp()
    const chosen =
      first === null && apps.length === 1 ? apps : apps.filter((app) => appIdentity(app) === first)
    if (chosen.length === 1) replace(appKey(chosen[0]!))
    // Only when the list has been loaded, not each time it changes.
  }, [state, replace])

  React.useEffect(() => {
    // The choice was changed in another tab.
    const update = (): void => setFirstApp(readFirstApp())
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [])

  const opensFirst = (app: AppInfo): boolean => appIdentity(app) === firstApp
  const saveFirst = (app: AppInfo | null): void => {
    const next = app && appIdentity(app)
    setFirstApp(next)
    saveFirstApp(next)
  }

  React.useEffect(() => {
    // Entries that are the same cannot be told apart. Forget the choice, or it
    // would move to the other one when the chosen one is removed.
    if (apps.filter(opensFirst).length < 2) return
    const stored = readFirstApp()
    // Another tab can have chosen something else in the meantime.
    if (stored === firstApp) saveFirst(null)
    else setFirstApp(stored)
  }, [apps, firstApp])

  // With other settings, it is another app. The user decides whether they want it.
  const isFirstMissing =
    state === 'ready' && apps.length > 0 && firstApp !== null && !apps.some(opensFirst)

  const { app: current, gone } = useOpenApp(apps, currentKey, state === 'ready', meant)

  React.useEffect(() => {
    if (current) confirm()
  }, [current, confirm])

  React.useEffect(() => {
    if (!gone) return
    setClosed(gone.name)
    replace(null)
  }, [gone, replace])

  React.useEffect(() => {
    // Apps that are gone must not take up room among the running ones.
    const refs = new Set(apps.map(appRef))
    setRunning((running) =>
      running.every((ref) => refs.has(ref)) ? running : running.filter((ref) => refs.has(ref)),
    )
  }, [apps])

  const shown = current && appRef(current)
  const settingUp = currentKey === SETUP
  const barVisible = !!current && (!fullScreen.active || barShown)
  const status = useStatus(apps, apps.length > 0 && !current && !settingUp)

  React.useEffect(() => {
    if (shown === undefined) return
    setRunning((refs) => [shown, ...refs.filter((ref) => ref !== shown)].slice(0, MAX_RUNNING_APPS))
    setBarShown(false)
    setClosed(null)
  }, [shown])

  React.useEffect(() => setBarShown(false), [fullScreen.active])

  React.useEffect(() => {
    if (!barShown) return
    // A tap inside the app takes the focus away from this page.
    const hide = (): void => setBarShown(false)
    window.addEventListener('blur', hide)
    return () => window.removeEventListener('blur', hide)
  }, [barShown])

  const reload = async (app: AppInfo): Promise<void> => {
    const frame = frames.current.get(appKey(app))
    const list = await refresh()
    // The panel asks for the login. Until then, the app is best left as it is.
    // And a newer request knows better than an outdated one.
    if (list === 'not-allowed' || list === 'outdated') return
    // If another app has taken its place, the panel closes this one by itself.
    if (list !== 'failed' && !list.some((other) => appRef(other) === appRef(app))) return
    if (!frame || frames.current.get(appKey(app)) !== frame) return
    try {
      // Without a list, the start page says what is wrong and waits.
      if (list === 'failed') throw new Error('Signal K does not answer')
      // Stay on the page the app is showing now.
      frame.contentWindow?.location.reload()
    } catch {
      // Also after the app has navigated to another site.
      frame.src = appUrl(app)
    }
  }

  // Two entries that are the same cannot be told apart later.
  const canOpenFirst = (app: AppInfo): boolean =>
    apps.filter((other) => appIdentity(other) === appIdentity(app)).length === 1

  const save = async (entries: AppEntry[], loaded: AppEntry[]): Promise<void> => {
    await saveEntries(entries, loaded)
    await reloadAfterRestart()
  }

  // The control that was just used is often gone afterwards. The focus must not
  // go with it, or keyboard and screen reader users have to start over.
  const hadFocus = React.useRef(false)
  React.useEffect(() => {
    const update = (event: FocusEvent): void => {
      hadFocus.current = !!root.current?.contains(event.target as Node)
    }
    document.addEventListener('focusin', update)
    return () => document.removeEventListener('focusin', update)
  }, [])
  React.useEffect(() => {
    const active = document.activeElement ?? document.body
    // An app keeps the focus while it is hidden behind the list.
    const isHidden = !!root.current?.contains(active) && active.closest('[hidden]') !== null
    if (!isHidden && !(hadFocus.current && active === document.body)) return
    root.current?.querySelector<HTMLElement>('[data-focus]')?.focus({ preventScroll: true })
  }, [shown, state, barVisible, settingUp, isFirstMissing])

  let content: React.ReactNode = null
  if (state === 'loading') {
    content = (
      <div className="ewp-opening" role="status">
        <div className="ewp-spinner" />
        Loading…
      </div>
    )
  } else if (state === 'not-allowed') {
    content = (
      <Note title="Please log in" alert>
        <p>Only Signal K administrators can open these apps.</p>
        <a className="ewp-button ewp-primary" href="#/login">
          Log in
        </a>
      </Note>
    )
  } else if (state === 'failed') {
    content = (
      <Note title="The apps could not be loaded" alert>
        <p>
          Signal K or this plugin is not running. The apps appear here by themselves once it is.
        </p>
        <button type="button" className="ewp-button ewp-primary" onClick={retry}>
          Try again
        </button>
      </Note>
    )
  } else if (settingUp) {
    content = <Setup load={loadEntries} save={save} onClose={() => open(null)} />
  } else if (apps.length === 0) {
    content = (
      <>
        {closed !== null && <ClosedMessage name={closed} />}
        <Note title="Add your first app">
          <p>
            Bring the other apps on your boat into Signal K, such as Grafana, Node-RED or Portainer,
            and switch between them here.
          </p>
          <button type="button" className="ewp-button ewp-primary" onClick={() => open(SETUP)}>
            Add an app
          </button>
          {fullScreen.active && (
            <button type="button" className="ewp-button" onClick={fullScreen.toggle}>
              <Icon name="exitFullScreen" />
              Exit full screen
            </button>
          )}
        </Note>
      </>
    )
  } else if (!current) {
    content = (
      <Home
        apps={apps}
        status={status}
        closed={closed}
        onForgetFirst={isFirstMissing ? () => saveFirst(null) : undefined}
        onOpen={open}
        onSetup={() => open(SETUP)}
        onExitFullScreen={fullScreen.active ? fullScreen.toggle : undefined}
      />
    )
  }

  const className = ['ewp', fullScreen.active && 'ewp-full', current && 'ewp-in-app']
    .filter(Boolean)
    .join(' ')

  return (
    <div ref={root} className={className} style={{ height }}>
      <style>{STYLES}</style>
      {barVisible && current && (
        <AppBar
          apps={apps}
          current={current}
          fullScreen={fullScreen.active}
          opensFirst={opensFirst(current)}
          onHome={() => open(null)}
          onOpen={(key) => {
            open(key)
            setBarShown(false)
          }}
          onReload={() => void reload(current)}
          onSetup={() => open(SETUP)}
          onToggleFullScreen={fullScreen.toggle}
          onToggleOpensFirst={
            canOpenFirst(current)
              ? () => saveFirst(opensFirst(current) ? null : current)
              : undefined
          }
        />
      )}
      {current && fullScreen.active && !barShown && (
        <button
          type="button"
          className="ewp-handle"
          data-focus
          onClick={() => setBarShown(true)}
          aria-label="Show the app bar"
          title="Show the app bar"
        >
          <Icon name="down" />
        </button>
      )}
      {loginExpired && (
        <p className="ewp-message ewp-login" role="alert">
          Your login to Signal K has expired.
          {/* In a new tab, so that the running apps stay. The panel notices the new login. */}
          <a className="ewp-button ewp-primary" href="#/login" target="_blank" rel="noreferrer">
            Log in
          </a>
        </p>
      )}
      {content}
      {/* Stays mounted behind the list of apps, so running apps keep their state. */}
      <div className="ewp-stage" hidden={!current}>
        {apps
          .filter((app) => app === current || running.includes(appRef(app)))
          // Not in the order of the list: when that changes, moving a frame in
          // the page would make the browser load it again.
          .sort((a, b) => (appRef(a) < appRef(b) ? -1 : 1))
          .map((app) => {
            const key = appKey(app)
            return (
              <AppFrame
                // Another app at the same address starts afresh.
                key={appRef(app)}
                app={app}
                visible={app === current}
                frameRef={(frame) => {
                  if (frame) frames.current.set(key, frame)
                  else frames.current.delete(key)
                }}
              />
            )
          })}
      </div>
    </div>
  )
}

export default AppPanel
