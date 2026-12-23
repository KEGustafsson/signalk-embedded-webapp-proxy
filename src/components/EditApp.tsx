import React from 'react'
import { fullAddress, isSameDevice, uncheckedAddress } from './address'
import { entryUrl, inspect, type AppEntry } from './api'
import { isAppPathTaken } from './appPath'
import { Button } from './Button'
import { useLifetime } from './lifetime'
import { Problem, type AddressProblem } from './Problem'

interface EditAppProps {
  entry: AppEntry
  others: AppEntry[]
  busy: boolean
  onSave: (entry: AppEntry) => void
}

const LINK_NAME = /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/

/** Change one app. A new address is checked, and its settings are worked out again. */
export const EditApp: React.FC<EditAppProps> = ({ entry, others, busy, onSave }) => {
  const [draft, setDraft] = React.useState(entry)
  const [address, setAddress] = React.useState(fullAddress(entry))
  const [seconds, setSeconds] = React.useState(String((entry.timeout ?? 0) / 1000))
  const [checking, setChecking] = React.useState(false)
  const [problem, setProblem] = React.useState<AddressProblem | null>(null)
  const lifetime = useLifetime()

  const set = (change: Partial<AppEntry>): void => setDraft({ ...draft, ...change })
  const isSignalK = address.trim().startsWith('/')
  const link = String(draft.appPath ?? '').trim()
  const linkProblem =
    link !== '' && !LINK_NAME.test(link)
      ? 'Use letters, digits and hyphens, and start with a letter.'
      : isAppPathTaken(link, others) && link !== ''
        ? 'Another app already uses this name.'
        : ''
  const timeout = Math.round(Number(seconds.replace(',', '.')) * 1000)
  const timeoutProblem = Number.isFinite(timeout) && timeout >= 0 ? '' : 'Type a number.'
  // A problem from the settings file must be visible from the start.
  const [more, setMore] = React.useState(linkProblem !== '' || timeoutProblem !== '')

  /** Without a new address, the page to open first and the icon stay. */
  const complete = (moved?: AppEntry): AppEntry => {
    const { appPath: _appPath, icon, startPage, ...rest } = draft
    return {
      ...rest,
      timeout,
      ...(link ? { appPath: link } : {}),
      ...(moved ?? {
        ...(startPage === undefined ? {} : { startPage }),
        ...(icon === undefined ? {} : { icon }),
      }),
    }
  }

  const isTouched = (field: 'allowSelfSigned' | 'rewritePaths'): boolean =>
    (draft[field] ?? false) !== (entry[field] ?? false)

  const save = async (trust = false): Promise<void> => {
    setProblem(null)
    if (address.trim() === fullAddress(entry)) {
      onSave(complete())
      return
    }
    const { signal } = lifetime.current
    const trusts = isTouched('allowSelfSigned') && draft.allowSelfSigned === true
    setChecking(true)
    try {
      const result = await inspect(address, { trust: trust || trusts, signal })
      if (signal.aborted) return
      if (result.ok) {
        const { name: _name, ...found } = result.app
        // What the user has chosen counts more than what was found. It still
        // does after a move, unless the app says that it must be left alone.
        const wasElsewhere = /^https?:/i.test(entryUrl(entry))
        const keepsLinks = isTouched('rewritePaths') || (wasElsewhere && found.rewritePaths)
        onSave(
          complete({
            ...found,
            allowSelfSigned: isTouched('allowSelfSigned')
              ? draft.allowSelfSigned === true
              : found.allowSelfSigned,
            rewritePaths: keepsLinks ? draft.rewritePaths === true : found.rewritePaths,
          }),
        )
      } else setProblem(result)
    } catch {
      if (!signal.aborted) setProblem({ reason: 'unknown' })
    } finally {
      if (!signal.aborted) setChecking(false)
    }
  }

  const saveUnchecked = (): void => {
    const place = uncheckedAddress(problem?.address ?? address)
    if (place === null) {
      setProblem({ reason: 'invalid' })
      return
    }
    // Trust in a certificate that cannot be verified was given to the old device.
    const keepsTrust = isTouched('allowSelfSigned') || isSameDevice(place.url, entryUrl(entry))
    onSave(complete({ ...place, allowSelfSigned: keepsTrust && draft.allowSelfSigned === true }))
  }

  const inactive = busy || checking

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <label className="ewp-field">
        <span className="ewp-label">Name</span>
        <input
          className="ewp-input"
          value={typeof draft.name === 'string' ? draft.name : ''}
          onChange={(event) => set({ name: event.target.value })}
        />
      </label>
      <label className="ewp-field">
        <span className="ewp-label">Address</span>
        <input
          className="ewp-input"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value)
            setProblem(null)
          }}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <details open={more} onToggle={(event) => setMore(event.currentTarget.open)}>
        <summary>More settings</summary>
        <label className="ewp-field">
          <span className="ewp-label">Name in links</span>
          <input
            className="ewp-input"
            value={String(draft.appPath ?? '')}
            onChange={(event) => set({ appPath: event.target.value })}
            aria-invalid={linkProblem !== ''}
            autoCapitalize="none"
            spellCheck={false}
          />
          <span className="ewp-hint">
            {linkProblem || 'Keeps bookmarks working when you change the order of the apps.'}
          </span>
        </label>
        {!isSignalK && (
          <>
            <label className="ewp-check">
              <input
                type="checkbox"
                checked={draft.allowSelfSigned ?? false}
                onChange={(event) => set({ allowSelfSigned: event.target.checked })}
              />
              <span>
                <span className="ewp-label">Trust the app’s own certificate</span>
                <span className="ewp-hint">
                  Needed for most apps on your own network that use https.
                </span>
              </span>
            </label>
            <label className="ewp-check">
              <input
                type="checkbox"
                checked={draft.rewritePaths ?? false}
                onChange={(event) => set({ rewritePaths: event.target.checked })}
              />
              <span>
                <span className="ewp-label">Adjust the app’s links</span>
                <span className="ewp-hint">
                  Leave this on unless the app is set up to run at the address of this plugin.
                </span>
              </span>
            </label>
            <label className="ewp-field">
              <span className="ewp-label">Longest wait for an answer, in seconds</span>
              <input
                className="ewp-input"
                value={seconds}
                onChange={(event) => setSeconds(event.target.value)}
                inputMode="decimal"
                aria-invalid={timeoutProblem !== ''}
              />
              <span className="ewp-hint">{timeoutProblem || '0 means no limit.'}</span>
            </label>
          </>
        )}
      </details>
      {problem && <Problem reason={problem.reason} />}
      <div className="ewp-actions">
        <Button
          type="submit"
          className="ewp-primary"
          inactive={inactive}
          disabled={linkProblem !== '' || timeoutProblem !== ''}
        >
          {checking ? 'Checking…' : 'Save'}
        </Button>
        {problem?.reason === 'certificate' ? (
          <Button inactive={inactive} onClick={() => void save(true)}>
            Trust it and save
          </Button>
        ) : (
          problem &&
          problem.reason !== 'invalid' && (
            <Button inactive={inactive} onClick={saveUnchecked}>
              Save anyway
            </Button>
          )
        )}
      </div>
    </form>
  )
}
