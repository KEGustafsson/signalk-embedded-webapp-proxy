import React from 'react'
import { AppBar } from './AppBar'
import { AppFrame } from './AppFrame'
import {
  appKey,
  fetchApps,
  fetchAppsAfterSaving,
  loadEntries,
  NotAllowedError,
  saveEntries,
  type AppEntry,
  type AppInfo,
  type AppStatus,
} from './api'
import { Home } from './Home'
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

type LoadState = 'loading' | 'ready' | 'failed' | 'not-allowed'

const Note: React.FC<{ title: string; children: React.ReactNode; alert?: boolean }> = ({
  title,
  children,
  alert,
}) => (
  <div className="ewp-note" role={alert ? 'alert' : undefined}>
    <h2>{title}</h2>
    {children}
  </div>
)

function sameIds(apps: AppInfo[], status: Map<string, AppStatus>): boolean {
  const ids = new Set(apps.map((app) => app.id))
  return ids.size === status.size && Array.from(ids).every((id) => status.has(id))
}

const AppPanel: React.FC = () => {
  const root = React.useRef<HTMLDivElement>(null)
  const frames = React.useRef(new Map<string, HTMLIFrameElement>())
  const [apps, setApps] = React.useState<AppInfo[]>([])
  const [state, setState] = React.useState<LoadState>('loading')
  const [attempt, setAttempt] = React.useState(0)
  const [running, setRunning] = React.useState<string[]>([])
  const [firstApp, setFirstApp] = React.useState(readFirstApp)
  const [barShown, setBarShown] = React.useState(false)
  const { current: currentKey, open, replace } = useNavigation()
  const fullScreen = useFullScreen(root)
  const height = usePanelHeight(root, fullScreen.active)

  React.useEffect(() => {
    // AbortController so an in-flight fetch from a previous mount/render does
    // not call setState after unmount.
    const controller = new AbortController()
    fetchApps(controller.signal).then(
      (list) => {
        setApps(list)
        setState('ready')
        if (list.length === 0) return
        const first = list.length === 1 ? list[0] : list.find((a) => appKey(a) === readFirstApp())
        if (first && readApp() === null) replace(appKey(first))
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState(error instanceof NotAllowedError ? 'not-allowed' : 'failed')
      },
    )
    return () => controller.abort()
  }, [attempt, replace])

  const current = apps.find((app) => appKey(app) === currentKey)
  const runningKey = current && appKey(current)
  const settingUp = currentKey === SETUP
  const status = useStatus(apps.length > 0 && !current && !settingUp)

  React.useEffect(() => {
    // The settings were changed elsewhere, so the list on screen is outdated.
    const outdated = status.size > 0 && !sameIds(apps, status)
    if (!outdated) return
    const controller = new AbortController()
    fetchApps(controller.signal).then(setApps, () => undefined)
    return () => controller.abort()
    // Only a new status can tell. Checking after each new list could go on forever.
  }, [status])

  React.useEffect(() => {
    if (runningKey === undefined) return
    setRunning((keys) =>
      [runningKey, ...keys.filter((key) => key !== runningKey)].slice(0, MAX_RUNNING_APPS),
    )
    setBarShown(false)
  }, [runningKey])

  React.useEffect(() => {
    if (!barShown) return
    // A tap inside the app takes the focus away from this page.
    const hide = (): void => setBarShown(false)
    window.addEventListener('blur', hide)
    return () => window.removeEventListener('blur', hide)
  }, [barShown])

  const reload = (key: string): void => {
    const frame = frames.current.get(key)
    try {
      // Stay on the page the app is showing now.
      frame?.contentWindow?.location.reload()
    } catch {
      // The app has navigated to another site. Go back to its start page.
      if (frame) frame.src = frame.getAttribute('src') ?? ''
    }
  }

  const toggleOpensFirst = (key: string): void => {
    const next = firstApp === key ? null : key
    setFirstApp(next)
    saveFirstApp(next)
  }

  const save = async (entries: AppEntry[]): Promise<void> => {
    await saveEntries(entries)
    setApps(await fetchAppsAfterSaving(entries))
  }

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
        <p>Signal K did not answer. Check that the server is running, then try again.</p>
        <button
          type="button"
          className="ewp-button ewp-primary"
          onClick={() => {
            setState('loading')
            setAttempt(attempt + 1)
          }}
        >
          Try again
        </button>
      </Note>
    )
  } else if (settingUp) {
    content = <Setup load={loadEntries} save={save} onClose={() => open(null)} />
  } else if (apps.length === 0) {
    content = (
      <Note title="Add your first app">
        <p>
          Bring the other apps on your boat into Signal K, such as Grafana, Node-RED or Portainer,
          and switch between them here.
        </p>
        <button type="button" className="ewp-button ewp-primary" onClick={() => open(SETUP)}>
          Add an app
        </button>
      </Note>
    )
  } else if (!current) {
    content = (
      <Home
        apps={apps}
        status={status}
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
      {current && (!fullScreen.active || barShown) && (
        <AppBar
          apps={apps}
          current={current}
          fullScreen={fullScreen.active}
          opensFirst={firstApp === appKey(current)}
          onHome={() => open(null)}
          onOpen={(key) => {
            open(key)
            setBarShown(false)
          }}
          onReload={() => reload(appKey(current))}
          onSetup={() => open(SETUP)}
          onToggleFullScreen={fullScreen.toggle}
          onToggleOpensFirst={() => toggleOpensFirst(appKey(current))}
        />
      )}
      {current && fullScreen.active && !barShown && (
        <button
          type="button"
          className="ewp-handle"
          onClick={() => setBarShown(true)}
          aria-label="Show the app bar"
          title="Show the app bar"
        >
          <Icon name="down" />
        </button>
      )}
      {content}
      {/* Stays mounted behind the list of apps, so running apps keep their state. */}
      <div className="ewp-stage" hidden={!current}>
        {apps
          .filter((app) => appKey(app) === runningKey || running.includes(appKey(app)))
          .map((app) => {
            const key = appKey(app)
            return (
              <AppFrame
                // Another app at the same address starts afresh.
                key={`${key} ${app.id}`}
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
