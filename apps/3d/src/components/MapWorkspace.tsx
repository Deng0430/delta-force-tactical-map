import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type * as L from 'leaflet'
import FlatMapView from './MapView'
import type { MapViewProps } from './MapView'
import '../styles/three.css'
import { useMapPresentation } from '../hooks/useMapPresentation'
import { metersPerMapUnitForBasemap } from '../config/mapMetricCalibration'
import { readFlatView } from '../three/TacticalViewport'
import { limitedDevice } from '../three/AdaptiveQuality'

const ThreeMapView = lazy(() => import('./ThreeMapView'))

/** Both views edit the exact same App state, history and tactical context. */
export default function MapWorkspace(props: MapViewProps) {
  const { mode, supported, setMode } = useMapPresentation(props.config.id)
  const mapId = props.config.id
  // Some scenes (e.g. Fault and Colosseum) have additional 3D registrations.
  // Never change the shared catalog or carry a scene-only scale back to 2D.
  const config = useMemo(() => {
    const base = props.config
    if (mode === '2d' || base.metersPerMapUnit != null) return base
    const scale = metersPerMapUnitForBasemap(base.id, base.tileUrl)
    return scale == null ? base : { ...base, metersPerMapUnit: scale }
  }, [mode, props.config])
  // MapContainer is keyed by map ID; don't attach a new scene to its predecessor.
  const [binding, setBinding] = useState<{ id: string; map: L.Map } | null>(null)
  const map = binding?.id === mapId ? binding.map : null
  // One scene per live map, created on its first 3D visit. A null view parks
  // that scene in 2D; changing maps unmounts it and releases its resources.
  const [scene, setScene] = useState<{ map: L.Map; view: ReturnType<typeof readFlatView> | null } | null>(null)
  useLayoutEffect(() => {
    if (mode === '3d' && map) {
      // Capture before resize and before reattaching the projected Leaflet methods.
      setScene({ map, view: readFlatView(map) })
    } else {
      setScene(previous => previous && previous.map === map ? (previous.view ? { map, view: null } : previous) : null)
    }
  }, [mode, map])
  const [threeNotice,setThreeNotice]=useState('')
  useEffect(() => {
    if (!props.mobileLayout || !scene) return
    const evict = () => {
      if (mode === '3d') {
        setThreeNotice('设备内存不足，已释放三维场景。')
        setMode('2d')
      }
      setScene(null)
    }
    // Retain a warm scene during quick switches. On smaller devices, don't
    // pin its WebGL buffers indefinitely while working in 2D.
    const timer = mode === '2d' && limitedDevice() ? window.setTimeout(evict,30000) : undefined
    window.addEventListener('map-memory-pressure',evict)
    return () => { window.clearTimeout(timer); window.removeEventListener('map-memory-pressure',evict) }
  },[props.mobileLayout,scene,mode,setMode])
  const onMapReady = useCallback((value: L.Map) => {
    setBinding(old => old?.map === value && old.id === mapId ? old : { id: mapId, map: value })
    props.onMapReady(value)
  }, [props.onMapReady, mapId])
  useEffect(() => {
    if (mode !== '2d' || !map) return
    const frame = requestAnimationFrame(() => map.invalidateSize({ animate: false }))
    return () => cancelAnimationFrame(frame)
  }, [mode, map])

  return <div className={`map-workspace mode-${mode}`} style={{ '--scene-left': props.leftOpen ? 'var(--left-panel-width, 300px)' : '12px' } as React.CSSProperties}>
    <div className="flat-map-engine">
      <FlatMapView {...props} config={config} presentation={mode} onMapReady={onMapReady} />
    </div>
    {supported && scene && scene.map === map && <Suspense fallback={mode === '3d' && <div className="map-3d-loading">正在加载 3D 视图…</div>}>
      <ThreeMapView key={mapId} {...props} config={config} map={scene.map} entryView={mode === '3d' ? scene.view : null}
        onDiscard={() => setScene(null)} onOpenFlat={reason => {setThreeNotice(reason??'');setMode('2d')}} />
    </Suspense>}
    {mode==='2d'&&threeNotice&&<div className="map-3d-fallback-notice" role="alert"><span>{threeNotice} 当前已回到 2D，战术数据保留。</span><button type="button" onClick={()=>setThreeNotice('')}>知道了</button></div>}
  </div>
}
