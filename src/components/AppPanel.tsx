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
import { AppBadge, Icon } from './icons'
import { Divider } from './Divider'
import { useFullScreen, useMedia, usePanelHeight } from './layout'
import { readPlace, SETUP, useNavigation } from './navigation'
import { useNight } from './night'
import { readFirstApp, readShare, saveFirstApp, saveShare } from './preferences'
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
  const [choosing, setChoosing] = React.useState(false)
  const [share, setShare] = React.useState(readShare)
  const [dragging, setDragging] = React.useState(false)
  const { app: currentKey, beside: besideKey, open, replace } = useNavigation()
  const { night, toggleNight } = useNight()
  const hasRoomForTwo = useMedia('(min-width: 700px)')
  const stacked = useMedia('(orientation: portrait)')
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
        if (first && readPlace().app === null) replace(appKey(first))
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState(error instanceof NotAllowedError ? 'not-allowed' : 'failed')
      },
    )
    return () => controller.abort()
  }, [attempt, replace])

  const current = apps.find((app) => appKey(app) === currentKey)
  const beside =
    (hasRoomForTwo && apps.find((app) => app !== current && appKey(app) === besideKey)) || null
  const runningKey = current && appKey(current)
  const runningBeside = beside && appKey(beside)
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
    setChoosing(false)
    if (runningKey === undefined) return
    const shown = runningBeside ? [runningKey, runningBeside] : [runningKey]
    setRunning((keys) =>
      [...shown, ...keys.filter((key) => !shown.includes(key))].slice(0, MAX_RUNNING_APPS),
    )
    setBarShown(false)
  }, [runningKey, runningBeside])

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

  const isSplit = current !== undefined && (beside !== null || choosing)

  /** The part of the stage for the first or the second of two apps. */
  const area = (first: boolean): React.CSSProperties => {
    if (!isSplit) return {}
    const edge = `${String(first ? 100 - share : share)}%`
    if (stacked) return first ? { bottom: edge } : { top: edge }
    return first ? { right: edge } : { left: edge }
  }

  const areaOf = (app: AppInfo): React.CSSProperties | null => {
    if (app === current) return area(true)
    return app === beside ? area(false) : null
  }

  /** Switch the first app. If the second one is chosen, the two trade places. */
  const switchTo = (key: string): void => {
    if (current && key === runningBeside) open(key, appKey(current))
    else open(key, runningBeside)
    setBarShown(false)
  }

  const changeShare = (next: number): void => {
    setShare(next)
    saveShare(next)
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
        night={night}
        onToggleNight={toggleNight}
        onExitFullScreen={fullScreen.active ? fullScreen.toggle : undefined}
      />
    )
  }

  const className = [
    'ewp',
    night && 'ewp-night',
    fullScreen.active && 'ewp-full',
    current && 'ewp-in-app',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div ref={root} className={className} style={{ height }}>
      <style>{STYLES}</style>
      {current && (!fullScreen.active || barShown) && (
        <AppBar
          apps={apps}
          current={current}
          beside={beside}
          onToggleBeside={
            hasRoomForTwo && apps.length > 1
              ? () => {
                  if (beside) open(appKey(current))
                  else setChoosing(!choosing)
                }
              : undefined
          }
          night={night}
          onToggleNight={toggleNight}
          fullScreen={fullScreen.active}
          opensFirst={firstApp === appKey(current)}
          onHome={() => open(null)}
          onOpen={switchTo}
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
      <div className={dragging ? 'ewp-stage ewp-dragging' : 'ewp-stage'} hidden={!current}>
        {apps
          .filter((app) => areaOf(app) !== null || running.includes(appKey(app)))
          .map((app) => {
            const key = appKey(app)
            return (
              <AppFrame
                // Another app at the same address starts afresh.
                key={`${key} ${app.id}`}
                app={app}
                area={areaOf(app)}
                frameRef={(frame) => {
                  if (frame) frames.current.set(key, frame)
                  else frames.current.delete(key)
                }}
              />
            )
          })}
        {current && choosing && !beside && (
          <div className="ewp-frame ewp-choose" style={area(false)}>
            <h2>Show beside {current.name}</h2>
            <ul className="ewp-rows">
              {apps
                .filter((app) => app !== current)
                .map((app) => (
                  <li key={appKey(app)}>
                    <button
                      type="button"
                      className="ewp-item"
                      onClick={() => open(appKey(current), appKey(app))}
                    >
                      <AppBadge name={app.name} icon={app.icon} />
                      {app.name}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {isSplit && (
          <Divider
            share={share}
            stacked={stacked}
            onChange={changeShare}
            onDragging={setDragging}
          />
        )}
      </div>
    </div>
  )
}

export default AppPanel
