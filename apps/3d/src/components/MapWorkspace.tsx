import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import type * as L from 'leaflet'
import FlatMapView from './MapView'
import type { MapViewProps } from './MapView'
import '../styles/three.css'
import { useMapPresentation } from '../hooks/useMapPresentation'

const ThreeMapView = lazy(() => import('./ThreeMapView'))

/** Both views edit the exact same App state, history and tactical context. */
export default function MapWorkspace(props: MapViewProps) {
  const { mode, supported, setMode } = useMapPresentation(props.config.id)
  const [hasOpenedThree, setHasOpenedThree] = useState(mode === '3d')
  const [map, setMap] = useState<L.Map | null>(null)
  const onMapReady = useCallback((value: L.Map) => {
    setMap(value)
    props.onMapReady(value)
  }, [props.onMapReady])
  useEffect(() => {
    if (mode === '2d' && map) requestAnimationFrame(() => map.invalidateSize({ animate: false }))
    if (mode === '3d') setHasOpenedThree(true)
  }, [mode, map])

  return <div className={`map-workspace mode-${mode}`} style={{ '--scene-left': props.leftOpen ? 'var(--left-panel-width, 300px)' : '12px', '--scene-right': props.rightOpen ? '250px' : '12px' } as React.CSSProperties}>
    <div className="flat-map-engine">
      <FlatMapView {...props} active={true} presentation={mode} onMapReady={onMapReady} />
    </div>
    {supported && (hasOpenedThree || mode === '3d') && <Suspense fallback={<div className="map-3d-loading">正在加载 3D 视图…</div>}>
      <ThreeMapView {...props} active={mode === '3d'} map={map} onOpenFlat={() => setMode('2d')} />
    </Suspense>}
  </div>
}
