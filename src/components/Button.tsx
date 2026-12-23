import React from 'react'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Cannot be used right now. Unlike `disabled`, this does not take the keyboard focus away. */
  inactive?: boolean
}

export const Button: React.FC<ButtonProps> = ({ inactive, className = '', onClick, ...rest }) => (
  <button
    type="button"
    {...rest}
    className={`ewp-button ${className}`.trim()}
    aria-disabled={inactive ? true : undefined}
    onClick={inactive ? (event) => event.preventDefault() : onClick}
  />
)
