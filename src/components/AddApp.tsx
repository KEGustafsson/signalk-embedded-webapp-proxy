import React from 'react'
import type { FailureReason } from '../shared/failure'
import { entryName, entryUrl, fetchSignalKApps, findApps, inspect, type AppEntry } from './api'
import { suggestAppPath } from './appPath'
import { AppBadge } from './icons'
import { Problem } from './Problem'

interface AddAppProps {
  apps: AppEntry[]
  busy: boolean
  onAdd: (entry: AppEntry) => void
}

/** The part of an address that tells apps apart. `localhost` is this device, like 127.0.0.1. */
function origin(url: string): string {
  try {
    const { hostname, port, protocol } = new URL(url)
    const host = hostname === 'localhost' ? '127.0.0.1' : hostname
    return `${host}:${port || (protocol === 'https:' ? '443' : '80')}`
  } catch {
    return url // a webapp of this Signal K server, or not an address at all
  }
}

type Found = AppEntry[] | 'searching' | 'failed'

function useFound(search: (signal: AbortSignal) => Promise<AppEntry[]>): Found {
  const [found, setFound] = React.useState<Found>('searching')
  React.useEffect(() => {
    const controller = new AbortController()
    search(controller.signal).then(setFound, () => {
      if (!controller.signal.aborted) setFound('failed')
    })
    return () => controller.abort()
  }, [search])
  return found
}

/** Offers the apps it can find, and works out the settings of any other from its address. */
export const AddApp: React.FC<AddAppProps> = ({ apps, busy, onAdd }) => {
  const onDevice = useFound(findApps)
  const signalK = useFound(fetchSignalKApps)
  const [address, setAddress] = React.useState('')
  const [checking, setChecking] = React.useState(false)
  const [problem, setProblem] = React.useState<FailureReason | 'invalid' | null>(null)

  const add = (entry: AppEntry): void =>
    onAdd({ ...entry, appPath: suggestAppPath(entryName(entry), apps) })

  const check = async (): Promise<void> => {
    setChecking(true)
    setProblem(null)
    try {
      const result = await inspect(address)
      if (result.ok) add({ ...result.app })
      else setProblem(result.reason)
    } catch {
      setProblem('unknown')
    } finally {
      setChecking(false)
    }
  }

  const addUnchecked = (): void => {
    const typed = address.trim().replace(/^:?(?=\d+$)/, '127.0.0.1:')
    const url = typed.includes('://') ? typed : `http://${typed}`
    try {
      add({ name: new URL(url).hostname, url, rewritePaths: true })
    } catch {
      setProblem('invalid')
    }
  }

  const list = (found: Found, nothing: string): React.ReactNode => {
    if (found === 'searching') return <p role="status">Searching…</p>
    if (found === 'failed') return <p>The search did not work. Reload the page to try again.</p>
    const fresh = found.filter(
      (entry) => !apps.some((app) => origin(entryUrl(app)) === origin(entryUrl(entry))),
    )
    if (fresh.length === 0) return <p>{nothing}</p>
    return (
      <ul className="ewp-rows">
        {fresh.map((entry) => (
          <li key={entry.url} className="ewp-row">
            <AppBadge name={entryName(entry)} icon={entry.icon} />
            <span className="ewp-row-text">
              <span className="ewp-row-name">{entryName(entry)}</span>
              {!entry.url?.startsWith('/') && <span className="ewp-row-address">{entry.url}</span>}
            </span>
            <button
              type="button"
              className="ewp-button ewp-outline"
              aria-label={`Add ${entryName(entry)}`}
              disabled={busy || checking}
              onClick={() => add(entry)}
            >
              Add
            </button>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void check()
        }}
      >
        <label className="ewp-field">
          <span className="ewp-label">Address of the app</span>
          <input
            className="ewp-input"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="192.168.1.10:3000"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <span className="ewp-hint">
            What you type in a browser to open it. Everything else is worked out for you.
          </span>
        </label>
        {problem && <Problem reason={problem} />}
        <div className="ewp-actions">
          <button
            type="submit"
            className="ewp-button ewp-primary"
            disabled={busy || checking || address.trim() === ''}
          >
            {checking ? 'Checking…' : problem ? 'Check again' : 'Add'}
          </button>
          {problem && problem !== 'invalid' && (
            <button
              type="button"
              className="ewp-button"
              disabled={busy || checking}
              onClick={addUnchecked}
            >
              Add it anyway
            </button>
          )}
        </div>
      </form>
      <h2>Found on this device</h2>
      {list(onDevice, 'No other apps found here.')}
      <h2>Signal K webapps</h2>
      {list(signalK, 'All installed webapps are in your list.')}
    </>
  )
}
