import Workbench, { type MapRendererExtension } from '../../2d/src/App'
import MapWorkspace from './components/MapWorkspace'
import MapViewSwitch from './components/MapViewSwitch'
import { supportsThreeView } from './config/mapSceneRegistry'
import { setThreeSettingsPanelSlot } from './hooks/threeSettingsSlot'

const renderer: MapRendererExtension = {
  Workspace: MapWorkspace,
  ViewSwitch: MapViewSwitch,
  supports: supportsThreeView,
  settingsHost: <div className="three-settings-host" ref={setThreeSettingsPanelSlot} />,
}

export default function App() {
  return <Workbench renderer={renderer} />
}
