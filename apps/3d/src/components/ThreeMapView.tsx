import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type * as L from 'leaflet'
import type { MapViewProps } from './MapView'
import { TrenchScene } from '../three/TrenchScene'
import { ThreeGroundLayer } from '../three/ThreeGroundLayer'
import { LeafletThreeProjection } from '../three/LeafletThreeProjection'
import { ExplorerCamera } from '../three/ExplorerCamera'
import { ThreeRegionBoundaries } from '../three/ThreeRegionBoundaries'
import type { ExplorationMode } from '../three/ExplorerCamera'
import { RenderScheduler } from '../three/RenderScheduler'
import { AdaptiveQuality } from '../three/AdaptiveQuality'
import type { QualityMode } from '../three/AdaptiveQuality'

interface Props extends MapViewProps { active: boolean; map: L.Map | null; onOpenFlat: () => void }
interface SceneRuntime {
  camera: THREE.PerspectiveCamera; controls: OrbitControls; renderer: THREE.WebGLRenderer
  terrain: TrenchScene; ground: ThreeGroundLayer; explorer: ExplorerCamera
  projection: LeafletThreeProjection | null; invalidate: () => void; reset: () => void; top: () => void
  activate: (active: boolean) => void
  quality: AdaptiveQuality; resize: () => void
}

export default function ThreeMapView(props: Props) {
  const host = useRef<HTMLDivElement>(null), runtime = useRef<SceneRuntime | null>(null), latest = useRef(props)
  latest.current = props
  const [load, setLoad] = useState({ message: '读取 3D 地形', progress: 0 }), [error, setError] = useState('')
  const [ready, setReady] = useState(false), [surface, setSurface] = useState<'material' | 'height' | 'structure'>('material')
  const [quality, setQuality] = useState<QualityMode>('auto'), [exaggeration, setExaggeration] = useState(1)
  const [enhanced,setEnhanced]=useState(true)
  const [exploration, setExploration] = useState<ExplorationMode>('orbit')
  const qualityRef = useRef(quality); qualityRef.current = quality
  const enhancedRef=useRef(enhanced);enhancedRef.current=enhanced

  useEffect(() => {
    if (!host.current || !props.map) return
    const element = host.current, map = props.map, abort = new AbortController()
    let closed = false, readyScene = false, projection: LeafletThreeProjection | null = null
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }) }
    catch { setError('3D 渲染器无法启动，请开启浏览器硬件加速。'); return }
    renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05
    renderer.domElement.className = 'three-map-canvas'; renderer.domElement.tabIndex = 0
    renderer.domElement.setAttribute('aria-label', '堑壕战 3D 地图')
    element.appendChild(renderer.domElement)
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#0e1112'); scene.fog = new THREE.Fog('#0e1112', 2400, 5000)
    scene.add(new THREE.HemisphereLight('#e1efff', '#747460', 1.45))
    const sun = new THREE.DirectionalLight('#fff0d5', 2.45); sun.position.set(-600, 1200, -500); scene.add(sun)
    const camera = new THREE.PerspectiveCamera(43, 1, 1, 8000)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true; controls.dampingFactor = .12; controls.minDistance = 15; controls.maxDistance = 2600; controls.maxPolarAngle = Math.PI * .485
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }; controls.screenSpacePanning = false
    const terrain = new TrenchScene(); scene.add(terrain.root)
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(1206, 28, 1206), new THREE.MeshStandardMaterial({ color: '#505c59', roughness: 1 }))
    pedestal.position.y = -38; scene.add(pedestal)
    const invalidate = () => scheduler.invalidate()
    let previousFrame = performance.now()
    const adaptive=new AdaptiveQuality(qualityRef.current,()=>resize())
    const render = () => {
      const now = performance.now(), delta = (now - previousFrame) / 1000; previousFrame = now
      const moving = explorer.mode === 'orbit' ? controls.update() : explorer.update(delta)
      if (readyScene) {
        const profile=adaptive.profile
        terrain.update(camera,profile.sharp,invalidate,{enabled:enhancedRef.current,smallTextures:profile.smallTextures,budget:profile.budget,firstPerson:explorer.mode!=='orbit'})
        ground.updateScale(camera, element.clientHeight)
        projection?.update()
        regions.update(explorer.mode !== 'orbit')
      }
      renderer.render(scene, camera)
      if (readyScene) adaptive.observe(now)
      return moving
    }
    const scheduler = new RenderScheduler(render, () => !closed && latest.current.active && !document.hidden)
    const ground = new ThreeGroundLayer({ scene, toWorld: terrain.toWorld, sampleHeight: (x,z) => terrain.sampleHeight(x,z) * terrain.exaggeration, invalidate })
    const regions = new ThreeRegionBoundaries(map,scene,(lat,lng)=>{
      const point=terrain.toWorld(lat,lng)
      point.y=terrain.sampleDisplayHeight(point.x,point.z)*terrain.exaggeration+.10
      return point
    },()=>`${terrain.displayRevision}:${terrain.exaggeration}`)
    const explorer = new ExplorerCamera(camera, renderer.domElement, controls.target, (x,z) => terrain.sampleDisplayHeight(x,z) * terrain.exaggeration, invalidate, mode => {
      controls.enabled = mode === 'orbit'; setExploration(mode)
      scene.background = new THREE.Color(mode === 'orbit' ? '#0e1112' : '#91a9ba')
      scene.fog = mode === 'orbit' ? new THREE.Fog('#0e1112',2400,5000) : new THREE.Fog('#91a9ba',200,700)
      map.getContainer().classList.toggle('three-exploring', mode !== 'orbit')
      if (mode !== 'orbit') map.closePopup()
      invalidate()
    })
    const focus = (lat: number, lng: number, distance?: number) => {
      if (explorer.mode !== 'orbit') explorer.exit()
      const next = terrain.toWorld(lat,lng), offset = camera.position.clone().sub(controls.target)
      if (distance != null) offset.setLength(THREE.MathUtils.clamp(distance, controls.minDistance, controls.maxDistance))
      controls.target.copy(next); camera.position.copy(next).add(offset); controls.update(); invalidate()
    }
    const reset = () => {
      explorer.exit(); controls.target.copy(terrain.toWorld(-128,128)); camera.position.copy(controls.target).add(new THREE.Vector3(720,1050,1050))
      controls.update(); projection?.end(); invalidate()
    }
    const top = () => {
      explorer.exit(); const distance = camera.position.distanceTo(controls.target)
      camera.position.copy(controls.target).add(new THREE.Vector3(0, Math.max(50,distance), .01)); controls.update(); projection?.end(); invalidate()
    }
    const bearing = () => {
      if (explorer.mode !== 'orbit') { const dir = camera.getWorldDirection(new THREE.Vector3()); return (THREE.MathUtils.radToDeg(Math.atan2(-dir.x,-dir.z)) + 360) % 360 }
      const offset = camera.position.clone().sub(controls.target)
      return (THREE.MathUtils.radToDeg(Math.atan2(offset.x,offset.z)) + 360) % 360
    }
    const setBearing = (value: number) => {
      if (explorer.mode !== 'orbit') { explorer.setBearing(value); return }
      const offset = camera.position.clone().sub(controls.target), radius = Math.hypot(offset.x,offset.z), angle = THREE.MathUtils.degToRad(value)
      camera.position.copy(controls.target).add(new THREE.Vector3(Math.sin(angle)*radius,offset.y,Math.cos(angle)*radius)); controls.update(); invalidate()
    }
    const zoom = (factor: number) => {
      if (explorer.mode !== 'orbit') return
      const offset = camera.position.clone().sub(controls.target), distance = THREE.MathUtils.clamp(offset.length()*factor, controls.minDistance, controls.maxDistance)
      camera.position.copy(controls.target).add(offset.setLength(distance)); controls.update(); projection?.end(); invalidate()
    }
    reset()
    const activate = (active: boolean) => {
      if (!readyScene) return
      if (active && !projection) {
        projection = new LeafletThreeProjection(map,{camera,terrain,target:controls.target,focus,bearing,setBearing,zoom,invalidate})
        map.getContainer().classList.add('three-projected-map')
      } else if (!active && projection) {
        explorer.exit(); projection.dispose(); projection = null
        map.getContainer().classList.remove('three-projected-map','three-exploring')
      }
      if (runtime.current) runtime.current.projection = projection
      invalidate()
    }
    const resize = () => {
      const width = Math.max(2,element.clientWidth), height = Math.max(2,element.clientHeight),profile=adaptive.profile
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,profile.dpr,Math.sqrt(profile.pixels/(width*height))))
      renderer.setSize(width,height,false); camera.aspect = width/height; camera.updateProjectionMatrix(); projection?.update(true); invalidate()
    }
    runtime.current = { camera, controls, renderer, terrain, ground, explorer, projection, invalidate, reset, top, activate,quality:adaptive,resize }
    const observer = new ResizeObserver(resize); observer.observe(element); resize()
    controls.addEventListener('change', invalidate)
    const end = () => projection?.end(); controls.addEventListener('end', end)
    let press: { x:number; y:number; editing:boolean } | null = null
    const editing = () => map.getContainer().classList.contains('drawing-mode') || map.getContainer().classList.contains('skill-action-mode')
    const down = (event: PointerEvent) => {
      if (!latest.current.active || explorer.mode !== 'orbit' || event.button !== 0 || !projection) return
      const consume = editing(); press = { x:event.clientX,y:event.clientY,editing:consume }
      if (consume) { controls.enabled = false; event.stopImmediatePropagation(); renderer.domElement.setPointerCapture(event.pointerId) }
      projection.forward('mousedown',event)
    }
    const move = (event: PointerEvent) => {
      if (!latest.current.active || explorer.mode !== 'orbit' || !projection) return
      if (!press || press.editing) projection.forward('mousemove',event)
    }
    const up = (event: PointerEvent) => {
      if (!press || event.button !== 0 || !projection) return
      const start = press; press = null
      projection.forward('mouseup',event)
      if (Math.hypot(event.clientX-start.x,event.clientY-start.y) < 5) projection.forward('click',event)
      controls.enabled = explorer.mode === 'orbit'
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId)
      projection.end(); invalidate()
    }
    const cancel = () => { press = null; controls.enabled = explorer.mode === 'orbit'; invalidate() }
    const context = (event: MouseEvent) => { event.preventDefault(); if (explorer.mode === 'orbit') projection?.forward('contextmenu',event) }
    const keydown = (event: KeyboardEvent) => {
      if (!latest.current.active || explorer.mode !== 'orbit' || event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true]')) return
      if (event.key === 'Home') { event.preventDefault(); reset() }
      if (event.key.toLowerCase() === 't' && !event.ctrlKey && !event.metaKey) top()
      if (!event.ctrlKey && !event.metaKey && ['w','a','s','d'].includes(event.key.toLowerCase())) {
        event.preventDefault()
        const forward = controls.target.clone().sub(camera.position).setY(0).normalize(), right = new THREE.Vector3().crossVectors(forward,new THREE.Vector3(0,1,0)).normalize()
        const direction = event.key.toLowerCase(), vector = direction === 'w' || direction === 's' ? forward : right
        const amount = Math.max(3,camera.position.distanceTo(controls.target)*.025) * (event.shiftKey ? 3 : 1) * (direction === 's' || direction === 'a' ? -1 : 1)
        camera.position.addScaledVector(vector,amount); controls.target.addScaledVector(vector,amount); projection?.end(); invalidate()
      }
    }
    renderer.domElement.addEventListener('pointerdown',down,true); renderer.domElement.addEventListener('pointermove',move)
    renderer.domElement.addEventListener('pointerup',up,true); renderer.domElement.addEventListener('pointercancel',cancel); renderer.domElement.addEventListener('contextmenu',context)
    window.addEventListener('keydown',keydown)
    const visibility = () => { previousFrame = performance.now(); if (!document.hidden) invalidate() }
    document.addEventListener('visibilitychange',visibility)
    const lost = (event: Event) => { event.preventDefault(); setError('3D 显示连接中断，请刷新或切换 2D。') }
    renderer.domElement.addEventListener('webglcontextlost',lost)
    void terrain.load((message,progress) => { if (!closed) setLoad({message,progress}) },abort.signal).then(() => {
      if (closed) return
      pedestal.position.y = (terrain.manifest?.terrain.minHeight ?? -20) - 16
      reset(); readyScene = true
      activate(latest.current.active)
      ground.update(latest.current,true); setReady(true); invalidate()
    }).catch(reason => { if (!closed && !abort.signal.aborted) setError(reason instanceof Error ? reason.message : '地图加载失败') })
    return () => {
      closed = true; abort.abort(); scheduler.dispose(); explorer.dispose(); projection?.dispose()
      map.getContainer().classList.remove('three-projected-map','three-exploring')
      observer.disconnect(); controls.dispose(); ground.dispose(); regions.dispose(); terrain.dispose()
      window.removeEventListener('keydown',keydown); document.removeEventListener('visibilitychange',visibility)
      pedestal.geometry.dispose(); (pedestal.material as THREE.Material).dispose(); renderer.dispose(); renderer.domElement.remove(); runtime.current = null
    }
  },[props.map])

  useEffect(() => {
    const current = runtime.current
    if (!current || !ready) return
    current.ground.group.visible = props.active
    if (!props.active) current.explorer.suspend()
    current.ground.update(props); current.invalidate()
  },[props,ready])
  useLayoutEffect(() => {
    const current = runtime.current
    if (!current || !ready) return
    current.activate(props.active)
  },[props.active,ready])
  useEffect(() => { const r = runtime.current; if (r) { r.terrain.setMode(surface); r.invalidate() } },[surface,ready])
  useEffect(() => { if (props.tool !== 'pan') runtime.current?.explorer.exit() },[props.tool])
  useEffect(() => { const r = runtime.current; if (r) { r.terrain.setExaggeration(exaggeration); r.ground.refresh(); r.projection?.update(true); r.invalidate() } },[exaggeration,ready])
  useEffect(() => {
    const r = runtime.current
    if (!r) return
    r.quality.setMode(quality);r.resize()
  },[quality,ready])
  useEffect(()=>{ runtime.current?.invalidate() },[enhanced])

  return <section className={`three-map-view${props.active ? ' active' : ''}${exploration !== 'orbit' ? ' exploring' : ''}`} aria-label="3D 地形视图">
    <div className="three-scene-host" ref={host} />
    {!ready && !error && <div className="map-3d-loading" role="status"><strong>堑壕战 · 3D 地形</strong><span>{load.message}</span><progress max="1" value={load.progress} /></div>}
    {error && <div className="map-region-error" role="alert"><p>{error}</p><div className="map-region-error-actions"><button type="button" onClick={() => location.reload()}>重新加载</button><button type="button" onClick={props.onOpenFlat}>切换 2D</button></div></div>}
    {ready && <div className="map-3d-options leaflet-control leaflet-bar">
      <div className="seg"><button className={`mode-btn ${exploration === 'orbit' ? 'active' : ''}`} onClick={() => runtime.current?.explorer.exit()} type="button">战术视角</button><button className={`mode-btn ${exploration !== 'orbit' ? 'active' : ''}`} onClick={() => { props.onTool('pan'); runtime.current?.explorer.enter() }} type="button">步行探索</button></div>
      <button type="button" className="mode-btn" onClick={() => runtime.current?.reset()} title="全图视角（Home）" aria-label="全图视角"><i className="fa-solid fa-expand" /></button>
      <button type="button" className="mode-btn" onClick={() => runtime.current?.top()} title="垂直俯视（T）" aria-label="垂直俯视"><i className="fa-solid fa-map" /></button>
      <label>显示<select aria-label="3D 显示方式" value={surface} onChange={event => setSurface(event.target.value as typeof surface)}><option value="material">实景材质</option><option value="height">高程设色</option><option value="structure">结构线框</option></select></label>
      <label>高差<select aria-label="高差显示倍数" value={exaggeration} onChange={event => setExaggeration(Number(event.target.value))}><option value="1">真实 ×1</option><option value="1.5">增强 ×1.5</option><option value="2">增强 ×2</option></select></label>
      <label>画质<select aria-label="3D 画质" value={quality} onChange={event => setQuality(event.target.value as QualityMode)}><option value="auto">自动</option><option value="light">流畅</option><option value="balanced">均衡</option><option value="sharp">清晰</option></select></label>
      <label>近景<select aria-label="3D 近景细节" value={enhanced?'enhanced':'standard'} onChange={event=>setEnhanced(event.target.value==='enhanced')}><option value="enhanced">增强</option><option value="standard">标准</option></select></label>
      {exploration !== 'orbit' && <span className="map-3d-exploration-status" role="status">{exploration === 'fly' ? '飞行中' : '步行中'} · 点击地图锁定视角 · WASD 移动 · Shift 加速 · 双击空格切换飞行 · 空格/E 上升 · Ctrl/Q 下降 · Esc 释放鼠标</span>}
    </div>}
    {exploration !== 'orbit' && <div className="map-3d-crosshair" aria-hidden="true">+</div>}
  </section>
}
