import React from 'react'
import { clampShare, MAX_SHARE, MIN_SHARE } from './preferences'

interface DividerProps {
  /** Room of the first app, in percent. */
  share: number
  /** True when the apps are above each other. */
  stacked: boolean
  onChange: (share: number) => void
  onDragging: (dragging: boolean) => void
}

/** Drag it, or use the arrow keys, to give one of two apps more room. */
export const Divider: React.FC<DividerProps> = ({ share, stacked, onChange, onDragging }) => {
  const [dragging, setDragging] = React.useState(false)

  const drag = (active: boolean): void => {
    setDragging(active)
    onDragging(active)
  }

  // It can also go while it is held, for example when the device is turned. The
  // apps would then never react to touch again.
  React.useEffect(() => () => onDragging(false), [onDragging])

  return (
    <div
      className="ewp-divider"
      style={stacked ? { top: `${String(share)}%` } : { left: `${String(share)}%` }}
      role="separator"
      tabIndex={0}
      aria-label="Room for the two apps"
      aria-orientation={stacked ? 'horizontal' : 'vertical'}
      aria-valuenow={share}
      aria-valuemin={MIN_SHARE}
      aria-valuemax={MAX_SHARE}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        drag(true)
      }}
      onPointerMove={(event) => {
        const stage = event.currentTarget.parentElement?.getBoundingClientRect()
        if (!dragging || !stage) return
        const part = stacked
          ? (event.clientY - stage.top) / stage.height
          : (event.clientX - stage.left) / stage.width
        if (Number.isFinite(part)) onChange(clampShare(part * 100))
      }}
      onPointerUp={() => drag(false)}
      onPointerCancel={() => drag(false)}
      onLostPointerCapture={() => drag(false)}
      onKeyDown={(event) => {
        const step = { ArrowLeft: -5, ArrowUp: -5, ArrowRight: 5, ArrowDown: 5 }[event.key]
        if (step === undefined) return
        event.preventDefault()
        onChange(clampShare(share + step))
      }}
    />
  )
}
