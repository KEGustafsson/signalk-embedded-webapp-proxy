import React from 'react'

const PATHS = {
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  fullScreen: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  exitFullScreen: 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5',
  more: 'M12 5v.01M12 12v.01M12 19v.01',
  down: 'M6 9l6 6 6-6',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  back: 'M15 5l-7 7 7 7',
  up: 'M6 15l6-6 6 6',
  plus: 'M12 5v14M5 12h14',
  beside: 'M4 5h16v14H4zM12 5v14',
  night: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
} as const

export const Icon: React.FC<{ name: keyof typeof PATHS }> = ({ name }) => (
  <svg
    className={`ewp-icon ewp-icon-${name}`}
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d={PATHS[name]} />
  </svg>
)

/** A colour that stays the same for the same name. */
function hueOf(name: string): number {
  let hash = 0
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hash
}

/** An app's icon. Its first letter, on its own colour, stands in until there is one. */
export const AppBadge: React.FC<{ name: string; icon?: string | undefined }> = ({ name, icon }) => {
  const [loaded, setLoaded] = React.useState<string>()
  const hasIcon = icon !== undefined && icon === loaded
  return (
    <span
      className="ewp-badge"
      style={hasIcon ? undefined : { backgroundColor: `hsl(${String(hueOf(name))}, 55%, 36%)` }}
      aria-hidden="true"
    >
      {!hasIcon && (Array.from(name.trim())[0]?.toUpperCase() ?? '?')}
      {icon && <img src={icon} alt="" hidden={!hasIcon} onLoad={() => setLoaded(icon)} />}
    </span>
  )
}
