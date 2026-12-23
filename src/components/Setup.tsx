import React from 'react'
import { MAX_APPS } from '../shared/setup'
import { AddApp } from './AddApp'
import { entryProblem } from './appPath'
import { fullAddress } from './address'
import { ChangedElsewhereError, entryName, entryUrl, type AppEntry } from './api'
import { Button } from './Button'
import { EditApp } from './EditApp'
import { AppBadge, Icon } from './icons'

type View = { name: 'list' } | { name: 'add' } | { name: 'edit'; index: number }

interface SetupProps {
  load: (signal: AbortSignal) => Promise<AppEntry[]>
  /** Gets the list that the change is based on, too. */
  save: (apps: AppEntry[], loaded: AppEntry[]) => Promise<void>
  /** Missing where the page around this one already has a way back. */
  onClose?: () => void
}

const TRUSTED =
  ' Its certificate cannot be verified, but it is trusted from now on. You can change this under “More settings”.'

/** Add, change, order and remove apps. Every change is saved right away. */
export const Setup: React.FC<SetupProps> = ({ load, save, onClose }) => {
  const root = React.useRef<HTMLDivElement>(null)
  const [apps, setApps] = React.useState<AppEntry[] | null>(null)
  const [view, setView] = React.useState<View>({ name: 'list' })
  const [removed, setRemoved] = React.useState<{ entry: AppEntry; index: number } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState('')
  /** What has just been saved, in words. */
  const [done, setDone] = React.useState('')
  const [attempt, setAttempt] = React.useState(0)
  /** Where the keyboard focus goes next. The control that was used is often gone. */
  const [focusOn, setFocusOn] = React.useState<string | null>(null)
  const latestView = React.useRef(view)
  latestView.current = view

  React.useEffect(() => {
    if (focusOn === null) return
    root.current?.querySelector<HTMLElement>(focusOn)?.focus()
    setFocusOn(null)
  }, [focusOn])

  React.useEffect(() => {
    const controller = new AbortController()
    setProblem('')
    load(controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return
        setApps(list)
        if (list.length === 0) setView({ name: 'add' })
      },
      () => {
        if (!controller.signal.aborted) setProblem('The settings could not be loaded.')
      },
    )
    return () => controller.abort()
    // Not again after a change: that comes from this screen itself.
  }, [attempt])

  /** Resolves to whether the change was saved. */
  const change = async (next: AppEntry[]): Promise<boolean> => {
    setBusy(true)
    setProblem('')
    setDone('')
    try {
      await save(next, apps ?? [])
      setApps(next)
      return true
    } catch (error) {
      if (error instanceof ChangedElsewhereError) {
        setApps(await load(new AbortController().signal).catch(() => apps))
        goTo({ name: 'list' })
        setProblem(
          'The apps were changed on another device. This is the new list. Please make your change again.',
        )
        return false
      }
      setProblem('The change could not be saved. Check the connection to Signal K and try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const goTo = (next: View): void => {
    setRemoved(null)
    setDone('')
    setProblem('')
    setView(next)
    setFocusOn('h1')
  }

  /** Save one app, and return to the list unless the user has already gone on. */
  const saveApp = async (next: AppEntry[], entry: AppEntry, before?: AppEntry): Promise<void> => {
    if (!(await change(next)) || latestView.current !== view) return
    goTo({ name: 'list' })
    const isNews = !before?.allowSelfSigned || entryUrl(before) !== entryUrl(entry)
    setDone(
      `${entryName(entry)} was ${before ? 'changed' : 'added'}.${entry.allowSelfSigned && isNews ? TRUSTED : ''}`,
    )
  }

  const message = problem && (
    <div className="ewp-message ewp-problem" role="alert">
      {problem}
    </div>
  )

  if (!apps) {
    return (
      <Screen title="Your apps" onBack={onClose} rootRef={root}>
        {message || <p role="status">Loading…</p>}
        {message && (
          <Button className="ewp-primary" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </Button>
        )}
      </Screen>
    )
  }

  if (view.name === 'add') {
    return (
      <Screen
        title="Add an app"
        onBack={apps.length > 0 ? () => goTo({ name: 'list' }) : onClose}
        rootRef={root}
      >
        {message}
        <AddApp apps={apps} busy={busy} onAdd={(entry) => void saveApp([...apps, entry], entry)} />
      </Screen>
    )
  }

  const edited = view.name === 'edit' ? apps[view.index] : undefined
  if (view.name === 'edit' && edited) {
    const others = apps.filter((_, index) => index !== view.index)
    return (
      <Screen title={entryName(edited)} onBack={() => goTo({ name: 'list' })} rootRef={root}>
        {message}
        <EditApp
          entry={edited}
          others={others}
          busy={busy}
          onSave={(entry) =>
            void saveApp(
              apps.map((app) => (app === edited ? entry : app)),
              entry,
              edited,
            )
          }
        />
      </Screen>
    )
  }

  const move = (from: number, to: number): void => {
    const next = [...apps]
    next.splice(to, 0, ...next.splice(from, 1))
    setRemoved(null)
    void change(next).then((saved) => {
      if (saved) setFocusOn(`[data-row="${String(to)}"] [data-do="${to < from ? 'up' : 'down'}"]`)
    })
  }

  const remove = (entry: AppEntry, index: number): void =>
    void change(apps.filter((app) => app !== entry)).then((saved) => {
      if (!saved) return
      setRemoved({ entry, index })
      setFocusOn('.ewp-undo button')
    })

  const bringBack = ({ entry, index }: { entry: AppEntry; index: number }): void => {
    const next = [...apps]
    next.splice(index, 0, entry)
    void change(next).then((saved) => {
      if (!saved) return
      setRemoved(null)
      setFocusOn(`[data-row="${String(index)}"] [data-do="remove"]`)
    })
  }

  return (
    <Screen title="Your apps" onBack={onClose} rootRef={root}>
      {message}
      {done && (
        <div className="ewp-message" role="status">
          {done}
        </div>
      )}
      {removed && (
        <div className="ewp-message ewp-undo" role="status">
          {entryName(removed.entry)} was removed.
          <Button inactive={busy} onClick={() => bringBack(removed)}>
            Undo
          </Button>
        </div>
      )}
      {apps.length > 0 ? (
        <ul className="ewp-rows">
          {apps.map((entry, index) => {
            const name = entryName(entry)
            const obstacle = entryProblem(entry, apps.slice(0, index))
            return (
              <li key={`${String(index)} ${name}`} className="ewp-row" data-row={index}>
                <AppBadge name={name} icon={entry.icon} />
                <span className="ewp-row-text">
                  <span className="ewp-row-name">{name}</span>
                  <span className="ewp-row-address">
                    {entryUrl(entry).startsWith('/') ? 'Signal K webapp' : fullAddress(entry)}
                  </span>
                  {obstacle && (
                    <span className="ewp-row-obstacle">
                      This app is not shown. {obstacle} Choose “Change” to correct it.
                    </span>
                  )}
                </span>
                <Button
                  data-do="up"
                  aria-label={`Move ${name} up`}
                  title="Move up"
                  inactive={busy || index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  <Icon name="up" />
                </Button>
                <Button
                  data-do="down"
                  aria-label={`Move ${name} down`}
                  title="Move down"
                  inactive={busy || index === apps.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <Icon name="down" />
                </Button>
                <Button
                  aria-label={`Change ${name}`}
                  inactive={busy}
                  onClick={() => goTo({ name: 'edit', index })}
                >
                  Change
                </Button>
                <Button
                  data-do="remove"
                  aria-label={`Remove ${name}`}
                  inactive={busy}
                  onClick={() => remove(entry, index)}
                >
                  Remove
                </Button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p>No apps yet.</p>
      )}
      <Button
        className="ewp-primary"
        inactive={busy || apps.length >= MAX_APPS}
        onClick={() => goTo({ name: 'add' })}
      >
        <Icon name="plus" />
        Add an app
      </Button>
      {apps.length >= MAX_APPS && (
        <p className="ewp-hint">There is room for {MAX_APPS} apps. Remove one to add another.</p>
      )}
    </Screen>
  )
}

const Screen: React.FC<{
  title: string
  onBack: (() => void) | undefined
  rootRef: React.Ref<HTMLDivElement>
  children: React.ReactNode
}> = ({ title, onBack, rootRef, children }) => (
  <div className="ewp-setup" ref={rootRef}>
    <div className="ewp-setup-inner">
      <div className="ewp-home-head">
        {onBack && (
          <Button onClick={onBack}>
            <Icon name="back" />
            Back
          </Button>
        )}
        <h1 className="ewp-title" tabIndex={-1} data-focus>
          {title}
        </h1>
      </div>
      {children}
    </div>
  </div>
)
