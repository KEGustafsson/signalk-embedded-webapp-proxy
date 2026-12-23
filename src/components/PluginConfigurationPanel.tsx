import React from 'react'
import { loadEntries, saveEntriesWith } from './api'
import { Setup } from './Setup'
import { STYLES } from './styles'

interface PluginConfigurationPanelProps {
  save: (configuration: object) => void
}

/**
 * Takes the place of the generated form on the server's plugin settings page.
 * That page hands over the settings from when it was opened. They may have been
 * changed since, so they are read again.
 */
const PluginConfigurationPanel: React.FC<PluginConfigurationPanelProps> = ({ save }) => (
  <div className="ewp">
    <style>{STYLES}</style>
    <Setup load={loadEntries} save={(apps, loaded) => saveEntriesWith(save, apps, loaded)} />
  </div>
)

export default PluginConfigurationPanel
