import React from 'react'
import { origin, uncheckedAddress } from './address'
import { entryName, entryUrl, fetchSignalKApps, findApps, inspect, type AppEntry } from './api'
import { suggestAppPath } from './appPath'
import { Button } from './Button'
import { AppBadge } from './icons'
import { useLifetime } from './lifetime'
import { Problem, type AddressProblem } from './Problem'

interface AddAppProps {
  apps: AppEntry[]
  busy: boolean
  onAdd: (entry: AppEntry) => void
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
  const [problem, setProblem] = React.useState<AddressProblem | null>(null)
  const lifetime = useLifetime()

  const add = (entry: AppEntry): void =>
    onAdd({ ...entry, appPath: suggestAppPath(entryName(entry), apps) })

  const check = async (trust = false): Promise<void> => {
    const { signal } = lifetime.current
    setChecking(true)
    setProblem(null)
    try {
      const result = await inspect(address, { trust, signal })
      if (signal.aborted) return
      if (result.ok) add({ ...result.app })
      else setProblem(result)
    } catch {
      if (!signal.aborted) setProblem({ reason: 'unknown' })
    } finally {
      if (!signal.aborted) setChecking(false)
    }
  }

  const addUnchecked = (): void => {
    const place = uncheckedAddress(problem?.address ?? address)
    if (place === null) setProblem({ reason: 'invalid' })
    else add({ name: new URL(place.url, location.href).hostname, ...place, rewritePaths: true })
  }

  const inactive = busy || checking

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
            <Button
              className="ewp-outline"
              aria-label={`Add ${entryName(entry)}`}
              inactive={inactive}
              onClick={() => add(entry)}
            >
              Add
            </Button>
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
            onChange={(event) => {
              setAddress(event.target.value)
              setProblem(null)
            }}
            placeholder="192.168.1.10:3000"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <span className="ewp-hint">
            What you type in a browser to open it, or the address of any page of the app that you
            want to see first. Everything else is worked out for you.
          </span>
        </label>
        {problem && <Problem reason={problem.reason} />}
        <div className="ewp-actions">
          <Button
            type="submit"
            className="ewp-primary"
            inactive={inactive}
            disabled={address.trim() === ''}
          >
            {checking ? 'Checking…' : problem ? 'Check again' : 'Add'}
          </Button>
          {problem?.reason === 'certificate' ? (
            <Button inactive={inactive} onClick={() => void check(true)}>
              Trust it and add
            </Button>
          ) : (
            problem &&
            problem.reason !== 'invalid' && (
              <Button inactive={inactive} onClick={addUnchecked}>
                Add it anyway
              </Button>
            )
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
