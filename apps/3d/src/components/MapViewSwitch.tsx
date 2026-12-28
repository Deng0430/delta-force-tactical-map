import { useMapPresentation } from '../hooks/useMapPresentation'
import { setThreeSettingsSlot } from '../hooks/threeSettingsSlot'

export default function MapViewSwitch({ mapId }: { mapId: string }) {
  const { mode, supported, setMode } = useMapPresentation(mapId)
  return <div className="mode-group seg map-dimension-switch" role="group" aria-label="地图视图">
    <button type="button" className={`mode-btn ${mode === '2d' ? 'active' : ''}`} aria-label="切换到 2D 视图" aria-pressed={mode === '2d'} onClick={() => setMode('2d')}>2D</button>
    <button type="button" className={`mode-btn ${mode === '3d' ? 'active' : ''}`} aria-label="切换到 3D 视图" aria-pressed={mode === '3d'} disabled={!supported} title={supported ? '切换到 3D 地图' : '此地图暂未接入 3D，2D 功能完整可用'} onClick={() => setMode('3d')}>3D</button>
    {mode === '3d' ? <span className="three-settings-slot" ref={setThreeSettingsSlot} /> : null}
  </div>
}
