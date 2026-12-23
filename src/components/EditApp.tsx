import React from 'react'
import type { FailureReason } from '../shared/failure'
import { isSameDevice, uncheckedUrl } from './address'
import { entryUrl, inspect, type AppEntry } from './api'
import { isAppPathTaken } from './appPath'
import { Problem } from './Problem'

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
  const [seconds, setSeconds] = React.useState(String((entry.timeout ?? 0) / 1000))
  const [checking, setChecking] = React.useState(false)
  const [problem, setProblem] = React.useState<FailureReason | 'invalid' | null>(null)

  const set = (change: Partial<AppEntry>): void => setDraft({ ...draft, ...change })
  const isSignalK = entryUrl(draft).trim().startsWith('/')
  const link = draft.appPath?.trim() ?? ''
  const linkProblem =
    link !== '' && !LINK_NAME.test(link)
      ? 'Use letters, digits and hyphens, and start with a letter.'
      : isAppPathTaken(link, others) && link !== ''
        ? 'Another app already uses this name.'
        : ''
  const timeout = Math.round(Number(seconds.replace(',', '.')) * 1000)
  const timeoutProblem = Number.isFinite(timeout) && timeout >= 0 ? '' : 'Type a number.'

  const complete = (change: Partial<AppEntry> = {}): AppEntry => {
    const { appPath: _appPath, icon, ...rest } = { ...draft, ...change }
    // The icon was found together with the old address.
    const keepsIcon = icon !== undefined && entryUrl(draft) === entryUrl(entry)
    return {
      ...rest,
      timeout,
      ...(link ? { appPath: link } : {}),
      ...(keepsIcon ? { icon } : {}),
    }
  }

  const save = async (): Promise<void> => {
    setProblem(null)
    if (entryUrl(draft) === entryUrl(entry)) {
      onSave(complete())
      return
    }
    setChecking(true)
    try {
      const result = await inspect(entryUrl(draft))
      if (result.ok) {
        const { url, allowSelfSigned, rewritePaths } = result.app
        onSave(complete({ url, allowSelfSigned, rewritePaths }))
      } else setProblem(result.reason)
    } catch {
      setProblem('unknown')
    } finally {
      setChecking(false)
    }
  }

  const saveUnchecked = (): void => {
    const url = uncheckedUrl(entryUrl(draft))
    if (url === null) {
      setProblem('invalid')
      return
    }
    // Trust in a certificate that cannot be verified was given to the old device.
    const keepsTrust = !entry.allowSelfSigned || isSameDevice(url, entryUrl(entry))
    onSave(complete({ url, allowSelfSigned: keepsTrust && draft.allowSelfSigned === true }))
  }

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
          value={entryUrl(draft)}
          onChange={(event) => set({ url: event.target.value })}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <details>
        <summary>More settings</summary>
        <label className="ewp-field">
          <span className="ewp-label">Name in links</span>
          <input
            className="ewp-input"
            value={draft.appPath ?? ''}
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
      {problem && <Problem reason={problem} />}
      <div className="ewp-actions">
        <button
          type="submit"
          className="ewp-button ewp-primary"
          disabled={busy || checking || linkProblem !== '' || timeoutProblem !== ''}
        >
          {checking ? 'Checking…' : 'Save'}
        </button>
        {problem && problem !== 'invalid' && (
          <button
            type="button"
            className="ewp-button"
            disabled={busy || checking}
            onClick={saveUnchecked}
          >
            Save anyway
          </button>
        )}
      </div>
    </form>
  )
}
