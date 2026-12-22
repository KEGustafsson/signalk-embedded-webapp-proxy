import React from 'react'
import { MAX_APPS } from '../shared/setup'
import { AddApp } from './AddApp'
import { ChangedElsewhereError, entryName, entryUrl, type AppEntry } from './api'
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

/** Add, change, order and remove apps. Every change is saved right away. */
export const Setup: React.FC<SetupProps> = ({ load, save, onClose }) => {
  const [apps, setApps] = React.useState<AppEntry[] | null>(null)
  const [view, setView] = React.useState<View>({ name: 'list' })
  const [removed, setRemoved] = React.useState<{ entry: AppEntry; index: number } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState('')
  const [added, setAdded] = React.useState<AppEntry | null>(null)

  React.useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(
      (list) => {
        setApps(list)
        if (list.length === 0) setView({ name: 'add' })
      },
      () => {
        if (!controller.signal.aborted) setProblem('The settings could not be loaded.')
      },
    )
    return () => controller.abort()
    // Only once: later changes come from this screen itself.
  }, [])

  /** Resolves to whether the change was saved. */
  const change = async (next: AppEntry[]): Promise<boolean> => {
    setBusy(true)
    setProblem('')
    setAdded(null)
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
    setAdded(null)
    setProblem('')
    setView(next)
  }

  const message = problem && (
    <div className="ewp-message ewp-problem" role="alert">
      {problem}
    </div>
  )

  if (!apps) {
    return <div className="ewp-setup">{message || <p role="status">Loading…</p>}</div>
  }

  if (view.name === 'add') {
    return (
      <Screen title="Add an app" onBack={apps.length > 0 ? () => goTo({ name: 'list' }) : onClose}>
        {message}
        <AddApp
          apps={apps}
          busy={busy}
          onAdd={(entry) =>
            void change([...apps, entry]).then((saved) => {
              if (!saved) return
              goTo({ name: 'list' })
              setAdded(entry)
            })
          }
        />
      </Screen>
    )
  }

  const edited = view.name === 'edit' ? apps[view.index] : undefined
  if (view.name === 'edit' && edited) {
    const others = apps.filter((_, index) => index !== view.index)
    return (
      <Screen title={entryName(edited)} onBack={() => goTo({ name: 'list' })}>
        {message}
        <EditApp
          entry={edited}
          others={others}
          busy={busy}
          onSave={(entry) =>
            void change(apps.map((app, index) => (index === view.index ? entry : app))).then(
              (saved) => {
                if (saved) goTo({ name: 'list' })
              },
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
    void change(next)
  }

  return (
    <Screen title="Your apps" onBack={onClose}>
      {message}
      {added && (
        <div className="ewp-message" role="status">
          {entryName(added)} was added.
          {added.allowSelfSigned &&
            ' Its certificate cannot be verified. It is trusted because the app is on your own network.'}
        </div>
      )}
      {removed && (
        <div className="ewp-message ewp-undo" role="status">
          {entryName(removed.entry)} was removed.
          <button
            type="button"
            className="ewp-button"
            disabled={busy}
            onClick={() => {
              const next = [...apps]
              next.splice(removed.index, 0, removed.entry)
              void change(next).then((saved) => {
                if (saved) setRemoved(null)
              })
            }}
          >
            Undo
          </button>
        </div>
      )}
      {apps.length > 0 ? (
        <ul className="ewp-rows">
          {apps.map((entry, index) => {
            const name = entryName(entry)
            return (
              <li key={`${String(index)} ${name}`} className="ewp-row">
                <AppBadge name={name} icon={entry.icon} />
                <span className="ewp-row-text">
                  <span className="ewp-row-name">{name}</span>
                  <span className="ewp-row-address">
                    {entryUrl(entry).startsWith('/') ? 'Signal K webapp' : entryUrl(entry)}
                  </span>
                </span>
                <button
                  type="button"
                  className="ewp-button"
                  aria-label={`Move ${name} up`}
                  title="Move up"
                  disabled={busy || index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  <Icon name="up" />
                </button>
                <button
                  type="button"
                  className="ewp-button"
                  aria-label={`Move ${name} down`}
                  title="Move down"
                  disabled={busy || index === apps.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <Icon name="down" />
                </button>
                <button
                  type="button"
                  className="ewp-button"
                  aria-label={`Change ${name}`}
                  disabled={busy}
                  onClick={() => goTo({ name: 'edit', index })}
                >
                  Change
                </button>
                <button
                  type="button"
                  className="ewp-button"
                  aria-label={`Remove ${name}`}
                  disabled={busy}
                  onClick={() =>
                    void change(apps.filter((_, other) => other !== index)).then((saved) => {
                      if (saved) setRemoved({ entry, index })
                    })
                  }
                >
                  Remove
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p>No apps yet.</p>
      )}
      <button
        type="button"
        className="ewp-button ewp-primary"
        disabled={busy || apps.length >= MAX_APPS}
        onClick={() => goTo({ name: 'add' })}
      >
        <Icon name="plus" />
        Add an app
      </button>
      {apps.length >= MAX_APPS && (
        <p className="ewp-hint">There is room for {MAX_APPS} apps. Remove one to add another.</p>
      )}
    </Screen>
  )
}

const Screen: React.FC<{
  title: string
  onBack: (() => void) | undefined
  children: React.ReactNode
}> = ({ title, onBack, children }) => (
  <div className="ewp-setup">
    <div className="ewp-setup-inner">
      <div className="ewp-home-head">
        {onBack && (
          <button type="button" className="ewp-button" onClick={onBack}>
            <Icon name="back" />
            Back
          </button>
        )}
        <h1 className="ewp-title">{title}</h1>
      </div>
      {children}
    </div>
  </div>
)
