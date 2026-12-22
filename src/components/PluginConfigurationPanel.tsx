import React from 'react'
import type { AppEntry } from './api'
import { Setup } from './Setup'
import { STYLES } from './styles'

interface PluginConfigurationPanelProps {
  configuration?: { apps?: AppEntry[]; [other: string]: unknown } | null
  save: (configuration: object) => void
}

/** Takes the place of the generated form on the server's plugin settings page. */
const PluginConfigurationPanel: React.FC<PluginConfigurationPanelProps> = ({
  configuration,
  save,
}) => (
  <div className="ewp">
    <style>{STYLES}</style>
    <Setup
      load={() => Promise.resolve(configuration?.apps ?? [])}
      save={(apps) => {
        save({ ...configuration, apps })
        return Promise.resolve()
      }}
    />
  </div>
)

export default PluginConfigurationPanel
