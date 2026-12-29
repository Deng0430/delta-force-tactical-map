import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { Polygon } from 'leaflet'
import type * as L from 'leaflet'
import type { MapViewProps } from './MapView'
import { TrenchScene } from '../three/TrenchScene'
import { ThreeGroundLayer } from '../three/ThreeGroundLayer'
import { LeafletThreeProjection } from '../three/LeafletThreeProjection'
import type { ProjectionViewport } from '../three/LeafletThreeProjection'
import { GroundOverlayPaths } from '../three/GroundOverlayPaths'
import { ExplorerCamera } from '../three/ExplorerCamera'
import { ExplorerMinimap } from '../three/ExplorerMinimap'
import { ThreeRegionBoundaries } from '../three/ThreeRegionBoundaries'
import type { ExplorationMode } from '../three/ExplorerCamera'
import { RenderScheduler } from '../three/RenderScheduler'
import { AdaptiveQuality } from '../three/AdaptiveQuality'
import type { QualityMode } from '../three/AdaptiveQuality'
import { createMapRenderer, releaseMapRenderer, scheduleMapInit, MapGraphicsError } from '../three/MapRendererLifecycle'
import { diagnosticText, rememberThreeFailure } from '../three/GraphicsDiagnostics'
import type { GraphicsDiagnostic, GraphicsFailureKind } from '../three/GraphicsDiagnostics'
import { SceneBudgetError } from '../three/SourceStreaming'
import ThreeSettingsDock from './ThreeSettingsDock'
import ExplorerTouchPad from './ExplorerTouchPad'
import { FrameSamples } from '../three/FrameSamples'
import { TacticalCameraKeys } from '../three/TacticalCameraKeys'
import { TacticalOrbitControls } from '../three/TacticalOrbitControls'
import { TacticalTouch } from '../three/TacticalTouch'
import { alignOrbitToFlatView, type readFlatView } from '../three/TacticalViewport'

interface Props extends MapViewProps {
  map: L.Map
  entryView: ReturnType<typeof readFlatView> | null
  onDiscard: () => void
  onOpenFlat: (reason?: string) => void
}
interface SceneRuntime {
  camera: THREE.PerspectiveCamera; controls: TacticalOrbitControls; renderer: THREE.WebGLRenderer
  terrain: TrenchScene; ground: ThreeGroundLayer; explorer: ExplorerCamera
  projection: LeafletThreeProjection | null; invalidate: () => void; reset: () => void; top: () => void
  activate: (view: Props['entryView']) => void
  quality: AdaptiveQuality; resize: () => void
}

const performanceCaptureEnabled = () => import.meta.env.DEV&&new URLSearchParams(location.search).has('perf3d')

export default function ThreeMapView(props: Props) {
  const { id: mapId, name: mapName } = props.config
  const stageId = props.modeData ? props.modeStageId : props.stages[props.capturedStageIndex]?.id
  const warehouseEvent = mapId === 'flashpoint' && stageId === 'S4'
    && (props.gameModeId === 'attack-defense' || props.gameModeId === 'winner-takes-all')
  const active = props.entryView !== null
  const host = useRef<HTMLDivElement>(null), runtime = useRef<SceneRuntime | null>(null), latest = useRef(props)
  latest.current = props
  const [load, setLoad] = useState({ message: '读取 3D 地形', progress: 0 }), [error, setError] = useState('')
  const [ready, setReady] = useState(false), [surface, setSurface] = useState<'material' | 'height' | 'structure'>('material')
  const [quality, setQuality] = useState<QualityMode>('auto'), [exaggeration, setExaggeration] = useState(1)
  const [retry, setRetry] = useState(0)
  const [failureKind,setFailureKind]=useState<GraphicsFailureKind>('render')
  const [copyResult,setCopyResult]=useState('')
  const diagnostic=useRef<GraphicsDiagnostic>({version:1,stage:'idle',profile:'auto',triangles:0,drawCalls:0,geometryBytes:0,nativeTextureBytes:0,previewTextureBytes:0,pendingTextures:0,frameMs:0})
  const perfEnabled=performanceCaptureEnabled()
  const frameSamples=useRef<FrameSamples|null>(null)
  const [perfCopy,setPerfCopy]=useState('')
  const [exploration, setExploration] = useState<ExplorationMode>('orbit')
  const qualityRef = useRef(quality); qualityRef.current = quality
  const exaggerationRef = useRef(exaggeration); exaggerationRef.current = exaggeration

  useEffect(() => {
    if (!host.current) return
    const enteredAt=performance.now()
    let startupMs:number|undefined
    frameSamples.current=performanceCaptureEnabled()?new FrameSamples():null
    setReady(false); setError(''); setLoad({ message: '读取 3D 地形', progress: 0 }); setExploration('orbit')
    setCopyResult('')
    const element = host.current, map = props.map
    return scheduleMapInit(()=>{
    const abort = new AbortController()
    let closed = false, readyScene = false, projection: LeafletThreeProjection | null = null
    let teardown = () => {}
    const fail = (message: string,kind:GraphicsFailureKind='render') => {
      if (closed) return
      setFailureKind(kind)
      if (latest.current.entryView) rememberThreeFailure(kind)
      diagnostic.current={...diagnostic.current,stage:'failed',kind,message}
      setError(message); setReady(false); teardown()
      if (latest.current.entryView && (kind === 'context-lost' || kind === 'blocked' || kind === 'creation' || kind === 'budget')) {
        latest.current.onOpenFlat(message)
      }
    }
    let renderer: THREE.WebGLRenderer
    const canvas = document.createElement('canvas')
    try { renderer = createMapRenderer(canvas) }
    catch (reason) { canvas.remove();fail(reason instanceof Error?reason.message:'WebGL2 渲染器创建失败',reason instanceof MapGraphicsError?reason.kind:'creation');return }
    renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05
    renderer.domElement.className = 'three-map-canvas'; renderer.domElement.tabIndex = 0
    renderer.domElement.setAttribute('aria-label', mapName + ' 3D 地图')
    element.appendChild(renderer.domElement)
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#0e1112'); scene.fog = new THREE.Fog('#0e1112', 2400, 5000)
    scene.add(new THREE.HemisphereLight('#e5edf4', '#84837b', 1.45))
    const sun = new THREE.DirectionalLight('#fff7ef', 2.45); sun.position.set(-600, 1200, -500); scene.add(sun)
    const camera = new THREE.PerspectiveCamera(43, 1, 1, 8000)
    const controls = new TacticalOrbitControls(camera, renderer.domElement)
    controls.enabled = false // Do not accumulate a drag while the entry pose is loading.
    controls.enableDamping = true; controls.dampingFactor = .12; controls.minDistance = 15; controls.maxDistance = 2600; controls.maxPolarAngle = Math.PI * .485
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }; controls.screenSpacePanning = false
    const terrain = new TrenchScene(mapId); scene.add(terrain.root)
    const mapScale = () => terrain.metersPerMapUnit * 256 / 1200
    const orbitFog = () => {
      const near = Math.max(2400 * mapScale(), controls.maxDistance - 200 * mapScale())
      return new THREE.Fog('#0e1112', near, near + 2600 * mapScale())
    }
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(1206, 28, 1206), new THREE.MeshStandardMaterial({ color: '#505c59', roughness: 1 }))
    pedestal.position.y = -38; scene.add(pedestal)
    const invalidate = () => { if (!closed) scheduler.invalidate() }
    let previousFrame = performance.now()
    const adaptive=new AdaptiveQuality(qualityRef.current,()=>resize(),latest.current.mobileLayout)
    terrain.textureLimit=adaptive.textureLimit
    let viewport: ProjectionViewport = { width: 2, height: 2, left: 0, top: 0, offsetX: 0, offsetY: 0 }
    let viewportDirty = true, bufferWidth = 0, bufferHeight = 0, dpr = 0
    let pendingPointer: PointerEvent | null = null
    const uploadTexture = (texture:THREE.Texture) => renderer.initTexture(texture)
    const render = (continuous:boolean) => {
      if (closed) return false
      if (renderer.getContext().isContextLost()) { fail('3D 图形上下文已丢失。资源已释放，战术部署不受影响；可从流畅档手动重试，或继续使用 2D。','context-lost'); return false }
      try {
      const now = performance.now(), delta = (now - previousFrame) / 1000; previousFrame = now
      if (viewportDirty) syncViewport()
      const keyboardMoving = explorer.mode === 'orbit' && keyboard.update(now)
      const moving = explorer.mode === 'orbit' ? controls.update() || keyboardMoving : explorer.update(delta)
      camera.updateMatrixWorld()
      const terrainStart = performance.now()
      if (readyScene) {
        const profile=adaptive.profile
        terrain.update(camera,profile.sharp,invalidate,{enabled:true,smallTextures:profile.smallTextures,budget:profile.budget,sourceBudget:profile.source,firstPerson:explorer.mode!=='orbit',viewportHeight:renderer.domElement.height,uploadTexture})
      }
      const overlayStart = performance.now()
      if (readyScene) {
        ground.updateFrame(camera, viewport.height, terrain.displayRevision, terrain.exaggeration, explorer.mode !== 'orbit')
        projection?.update(viewport, explorer.mode !== 'orbit')
        regions?.update(explorer.mode !== 'orbit')
        minimap?.draw(camera,latest.current,explorer.mode === 'orbit' ? controls.target : undefined)
        flushPointer()
      }
      const renderStart = performance.now()
      renderer.render(scene, camera)
      const renderSubmitMs = performance.now() - renderStart
      const stats = terrain.sourceTextureStats
      const models=terrain.sourceDisplayStats
      if(readyScene&&startupMs===undefined)startupMs=performance.now()-enteredAt
      diagnostic.current={version:1,stage:readyScene?'rendering':'loading',profile:adaptive.profile.name,triangles:renderer.info.render.triangles,drawCalls:renderer.info.render.calls,
        geometryBytes:(terrain.sourceDisplayStats?.geometryBytes??terrain.catalogGeometryBytes)+(terrain.terrainDisplayStats?.geometryBytes??0),nativeTextureBytes:stats?.fullBytes??terrain.catalogTextureBytes,previewTextureBytes:stats?.previewBytes??0,pendingTextures:stats?.pending??0,frameMs:performance.now()-now,
        requestedProfile:adaptive.mode,safetyLimited:adaptive.safetyLimited,renderWidth:renderer.domElement.width,renderHeight:renderer.domElement.height,
        textureMaxSize:adaptive.profile.source.textureMaxSize,normalMaxSize:adaptive.profile.source.normalMaxSize,uploadBytes:stats?.frameUploadBytes??0,metricsSource:'last-rendered-frame',
        bootstrapBytes:stats?.bootstrapBytes??0,pendingLods:terrain.sourceDisplayStats?.pendingLods??0,matricesWritten:terrain.sourceDisplayStats?.matricesWritten??0,
        sceneUpdateMs:overlayStart-terrainStart,overlayUpdateMs:renderStart-overlayStart,renderSubmitMs,frameIntervalMs:continuous?delta*1000:undefined,
        startupMs,startupModelBytes:models?.startupModelBytes,detailCacheBytes:models?.detailCacheBytes,
        pendingDetailPacks:models?.pendingDetailPacks,overviewCalls:models?.overviewCalls}
      if(readyScene)frameSamples.current?.add(diagnostic.current)
      if (readyScene) adaptive.observe(now,continuous,diagnostic.current.frameMs)
      return moving || terrain.pendingResources
      } catch (reason) {
        if(reason instanceof SceneBudgetError){fail(reason.message,'budget');return false}
        fail('3D 绘制失败，已释放本次场景资源。可重试 3D 或切换 2D，战术部署不会被清空。' + (reason instanceof Error ? `（${reason.message}）` : ''))
        return false
      }
    }
    const scheduler = new RenderScheduler(render, () => !closed && !!projection && !!latest.current.entryView && !document.hidden)
    scheduler.frameInterval = () => adaptive.frameInterval
    const placementHeight = terrain.placementHeight
    const ground = new ThreeGroundLayer({ scene, toWorld: terrain.toWorld, sampleHeight: placementHeight, invalidate })
    const paths = new GroundOverlayPaths(terrain)
    let regions: ThreeRegionBoundaries | undefined
    let minimap: ExplorerMinimap | undefined
    const explorer = new ExplorerCamera(camera, renderer.domElement, controls.target, terrain.explorationFloor, invalidate, mode => {
      keyboard.stop(); controls.clearPointerPivot()
      controls.enabled = mode === 'orbit'; if (!closed) setExploration(mode)
      scene.background = new THREE.Color(mode === 'orbit' ? '#0e1112' : '#91a9ba')
      scene.fog = mode === 'orbit' ? orbitFog() : new THREE.Fog('#91a9ba',200,700)
      map.getContainer().classList.toggle('three-exploring', mode !== 'orbit')
      if (mode !== 'orbit') map.closePopup()
      invalidate()
    }, (from,to) => terrain.collision.move(from,to,terrain.exaggeration), () => terrain.metersPerMapUnit*128 - 2)
    const keyboard = new TacticalCameraKeys(camera, controls, () => viewport.height,
      placementHeight,
      () => !closed && !!projection && explorer.mode === 'orbit' && controls.enabled, invalidate)
    const focus = (lat: number, lng: number, distance?: number) => {
      if (explorer.mode !== 'orbit' && editing()) return
      keyboard.stop(); controls.clearPointerPivot()
      if (explorer.mode !== 'orbit') explorer.exit()
      const next = terrain.toWorld(lat,lng), offset = camera.position.clone().sub(controls.target)
      if (distance != null) offset.setLength(THREE.MathUtils.clamp(distance, controls.minDistance, controls.maxDistance))
      controls.target.copy(next); camera.position.copy(next).add(offset); controls.update(); invalidate()
    }
    const overviewPose = () => {
      controls.target.copy(terrain.toWorld(-128,128)); camera.position.copy(controls.target).add(new THREE.Vector3(720,1050,1050).multiplyScalar(mapScale()))
    }
    const reset = () => {
      keyboard.stop(); controls.clearPointerPivot(); explorer.exit(); overviewPose()
      controls.update(); invalidate()
    }
    const top = (heading = 0) => {
      keyboard.stop(); controls.clearPointerPivot()
      explorer.exit(); const distance = camera.position.distanceTo(controls.target)
      const azimuth = THREE.MathUtils.degToRad(heading)
      // Keep a tiny horizontal component so OrbitControls retains the heading at the pole.
      camera.position.copy(controls.target).add(new THREE.Vector3(.01*Math.sin(azimuth), Math.max(50,distance), .01*Math.cos(azimuth)))
      controls.update(); invalidate()
    }
    const direction = new THREE.Vector3()
    const bearing = () => {
      if (explorer.mode !== 'orbit') { const dir = camera.getWorldDirection(direction); return (THREE.MathUtils.radToDeg(Math.atan2(-dir.x,-dir.z)) + 360) % 360 }
      return (THREE.MathUtils.radToDeg(Math.atan2(camera.position.x-controls.target.x,camera.position.z-controls.target.z)) + 360) % 360
    }
    const setBearing = (value: number) => {
      if (explorer.mode !== 'orbit') { explorer.setBearing(value); return }
      controls.clearPointerPivot()
      const offset = camera.position.clone().sub(controls.target), radius = Math.hypot(offset.x,offset.z), angle = THREE.MathUtils.degToRad(value)
      camera.position.copy(controls.target).add(new THREE.Vector3(Math.sin(angle)*radius,offset.y,Math.cos(angle)*radius)); controls.update(); invalidate()
    }
    const zoom = (factor: number) => {
      if (explorer.mode !== 'orbit') return
      controls.clearPointerPivot()
      const offset = camera.position.clone().sub(controls.target), distance = THREE.MathUtils.clamp(offset.length()*factor, controls.minDistance, controls.maxDistance)
      camera.position.copy(controls.target).add(offset.setLength(distance)); controls.update(); invalidate()
    }
    const activate = (view: Props['entryView']) => {
      if (!readyScene) return
      if (view && !projection) {
        const scale = mapScale()
        syncViewport()
        controls.minDistance = 15; controls.maxDistance = 2600 * scale
        alignOrbitToFlatView(view, camera, controls, terrain, viewport.height)
        camera.far = Math.max(8000 * scale, controls.maxDistance + 3000 * scale)
        camera.updateProjectionMatrix()
        scene.fog = orbitFog()
        previousFrame = performance.now()
        controls.enabled = true
        ground.group.visible = true
        ground.update(latest.current,true)
        regions = new ThreeRegionBoundaries(map,scene,paths,layer => layer instanceof Polygon)
        projection = new LeafletThreeProjection(map,{camera,terrain,target:controls.target,zoomLimits:controls,focus,bearing,setBearing,zoom,invalidate,
          invalidateViewport:resize,isPolygon:layer=>layer instanceof Polygon},paths)
        map.getContainer().classList.add('three-projected-map')
        minimap = new ExplorerMinimap(map.getContainer(),terrain,latest.current.config,invalidate)
        resize()
      } else if (!view && projection) {
        keyboard.stop(); touch.reset(); explorer.exit(); cancel(); rightPressTool = undefined
        projection.dispose(); projection = null
        controls.enabled = false
        // Consume residual orbit damping only after handing off the visible pose.
        controls.enableDamping = false; controls.update(); controls.enableDamping = true
        ground.group.visible = false
        regions?.dispose(); regions = undefined
        minimap?.dispose(); minimap = undefined
        map.getContainer().classList.remove('three-projected-map','three-exploring')
      }
      if (runtime.current) runtime.current.projection = projection
      invalidate()
    }
    const resize = () => { viewportDirty = true; invalidate() }
    const syncViewport = () => {
      // Read both boxes before updating the framebuffer. Leaflet coordinates
      // use the canvas CSS rect and map origin, never canvas.width/height.
      const rect = element.getBoundingClientRect(), container = map.getContainer(), layerRect = container.getBoundingClientRect()
      const width = Math.max(2,rect.width), height = Math.max(2,rect.height)
      const left = layerRect.left + container.clientLeft, top = layerRect.top + container.clientTop
      viewport = { width, height, left, top, offsetX: rect.left - left, offsetY: rect.top - top }
      const profile = adaptive.profile, pixelRatio = Math.min(window.devicePixelRatio || 1,profile.dpr,Math.sqrt(profile.pixels/(width*height)))
      if (width !== bufferWidth || height !== bufferHeight || pixelRatio !== dpr) {
        renderer.setDrawingBufferSize(width,height,pixelRatio)
        bufferWidth = width; bufferHeight = height; dpr = pixelRatio
      }
      if (camera.aspect !== width/height) { camera.aspect = width/height; camera.updateProjectionMatrix() }
      viewportDirty = false
    }
    runtime.current = { camera, controls, renderer, terrain, ground, explorer, projection, invalidate, reset, top, activate,quality:adaptive,resize }
    const observer = new ResizeObserver(resize); observer.observe(element); observer.observe(map.getContainer()); resize()
    window.addEventListener('resize',resize)
    controls.addEventListener('change', invalidate)
    const startGesture = () => projection?.beginGesture(), endGesture = () => projection?.endGesture()
    controls.addEventListener('start', startGesture); controls.addEventListener('end', endGesture)
    let press: { x:number; y:number; editing:boolean } | null = null
    let rightPressTool: Props['tool'] | undefined
    const editing = () => latest.current.tool !== 'pan' || map.getContainer().classList.contains('drawing-mode') || map.getContainer().classList.contains('skill-action-mode')
    const canEdit = () => explorer.mode === 'orbit' || (document.pointerLockElement !== renderer.domElement && editing())
    const down = (event: PointerEvent) => {
      if (event.button === 2) rightPressTool = latest.current.tool
      if (event.button !== 0 || !projection || !canEdit()) return
      const consume = editing()
      if (!consume && controls.preparePointerOrbit(event,projection)) return
      const hit = projection.forward('mousedown',event)
      if (consume) {
        event.stopImmediatePropagation()
        if (!hit) return
        controls.enabled = false
        if (event.pointerType !== 'touch') renderer.domElement.setPointerCapture(event.pointerId)
      }
      press = { x:event.clientX,y:event.clientY,editing:consume }
    }
    const move = (event: PointerEvent) => {
      if (!projection || !canEdit()) return
      if (press?.editing || (!press && editing())) { pendingPointer = event; invalidate() }
    }
    const flushPointer = () => {
      if (pendingPointer && canEdit()) projection?.forward('mousemove',pendingPointer)
      pendingPointer = null
    }
    const up = (event: PointerEvent) => {
      if (!press || event.button !== 0 || !projection) return
      const start = press; press = null; flushPointer()
      projection.forward('mouseup',event)
      if (Math.hypot(event.clientX-start.x,event.clientY-start.y) < 5) projection.forward('click',event)
      controls.enabled = explorer.mode === 'orbit'
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId)
      invalidate()
    }
    const cancel = () => { press = null; pendingPointer = null; controls.clearPointerPivot(); projection?.cancelPointer(); controls.enabled = explorer.mode === 'orbit'; invalidate() }
    const context = (event: MouseEvent) => {
      event.preventDefault()
      // Windows can emit contextmenu on button-up. A release initiated in
      // look mode must not cancel a tool selected in between the two events.
      const startedWith = rightPressTool
      rightPressTool = undefined
      if (explorer.mode !== 'orbit' && startedWith && startedWith !== latest.current.tool) return
      if (explorer.mode !== 'orbit' && latest.current.tool !== 'pan') {
        // The curve-confirm and return-to-pan handlers live on the DOM
        // container, not just on the projected Leaflet event emitter.
        map.getContainer().dispatchEvent(new MouseEvent('contextmenu', {
          bubbles:true, cancelable:true, button:2, clientX:event.clientX, clientY:event.clientY,
        }))
      } else if (canEdit()) projection?.forward('contextmenu',event)
    }
    const keydown = (event: KeyboardEvent) => {
      if (!projection || explorer.mode !== 'orbit' || event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true]')) return
      if (event.key === 'Home') { event.preventDefault(); reset() }
      if (event.key.toLowerCase() === 't' && !event.ctrlKey && !event.metaKey) top()
    }
    const touch = new TacticalTouch({
      canvas, camera, controls, editing, down, move, up, cancel, invalidate,
      markerTap: event => {
        const target=event.target
        if (!(target instanceof Element) || !map.getContainer().contains(target) ||
            !target.closest('.prop-marker-wrap,.cap-marker-wrap,.spawn-marker-wrap')) return null
        // The canvas captures even this contact so a drag or twist cannot
        // activate a base. Forward a confirmed tap to the original sub-target
        // (including a spawn's vehicle button), never to draggable units.
        return () => {
          if (target.isConnected) target.dispatchEvent(new MouseEvent('click',{
            bubbles:true,cancelable:true,view:window,detail:1,clientX:event.clientX,clientY:event.clientY,
          }))
        }
      },
      enabled: () => !!projection && !closed && explorer.mode === 'orbit',
      edge: () => terrain.metersPerMapUnit * 128,
      floor: placementHeight,
      begin: () => { keyboard.stop(); controls.clearPointerPivot(); startGesture() },
      end: endGesture,
    })
    renderer.domElement.addEventListener('pointerdown',down,true); renderer.domElement.addEventListener('pointermove',move)
    renderer.domElement.addEventListener('pointerup',up,true); renderer.domElement.addEventListener('pointercancel',cancel); renderer.domElement.addEventListener('contextmenu',context)
    window.addEventListener('keydown',keydown)
    const visibility = () => {
      previousFrame = performance.now()
      if (document.hidden) { touch.reset(); explorer.suspend(); keyboard.stop() }
      else resize()
    }
    document.addEventListener('visibilitychange',visibility)
    const lost = (event: Event) => { event.preventDefault(); fail('3D 图形上下文已丢失。资源已释放，战术部署不受影响；可从流畅档手动重试，或继续使用 2D。','context-lost') }
    renderer.domElement.addEventListener('webglcontextlost',lost)
    teardown = () => {
      if (closed) return
      closed = true; readyScene = false
      // Stop work and remove loss listeners before intentionally releasing GL.
      abort.abort(); scheduler.dispose(); observer.disconnect(); touch.dispose(); keyboard.dispose()
      renderer.domElement.removeEventListener('webglcontextlost',lost)
      renderer.domElement.removeEventListener('pointerdown',down,true); renderer.domElement.removeEventListener('pointermove',move)
      renderer.domElement.removeEventListener('pointerup',up,true); renderer.domElement.removeEventListener('pointercancel',cancel); renderer.domElement.removeEventListener('contextmenu',context)
      controls.removeEventListener('change',invalidate)
      controls.removeEventListener('start',startGesture); controls.removeEventListener('end',endGesture)
      window.removeEventListener('resize',resize)
      window.removeEventListener('keydown',keydown); document.removeEventListener('visibilitychange',visibility)
      explorer.exit()
      explorer.dispose(); projection?.dispose(); projection = null
      minimap?.dispose()
      map.getContainer().classList.remove('three-projected-map','three-exploring')
      controls.dispose(); ground.dispose(); regions?.dispose(); terrain.dispose()
      pedestal.geometry.dispose(); (pedestal.material as THREE.Material).dispose(); scene.clear()
      if (runtime.current?.renderer === renderer) runtime.current = null
      releaseMapRenderer(renderer)
    }
    void terrain.load((message,progress) => { if (!closed) setLoad({message,progress}) },abort.signal).then(() => {
      if (closed) return
      const scale = mapScale()
      terrain.setExaggeration(exaggerationRef.current)
      pedestal.scale.set(scale,1,scale)
      pedestal.position.y = terrain.explorationBase - 14.01
      readyScene = true
      setReady(true)
    }).catch(reason => { if (!closed && !abort.signal.aborted) fail('地图资源加载失败：' + (reason instanceof Error ? reason.message : '未知资源错误'),'resource') })
    return teardown
    })
  },[props.map,retry,mapId,mapName])

  useEffect(() => {
    const current = runtime.current
    if (!current || !ready || !props.entryView) return
    current.ground.update(props)
    current.invalidate()
  },[props,ready])
  useLayoutEffect(() => {
    const current = runtime.current
    if (!ready || !current) return
    const eye = current.explorer.mode === 'orbit' ? undefined : current.camera.position
    if (current.terrain.setMajorEvent(warehouseEvent, eye)) current.explorer.onFloorRestored()
    current.invalidate()
  }, [ready, warehouseEvent])
  useLayoutEffect(() => {
    if (ready) runtime.current?.activate(props.entryView)
  },[props.entryView,ready])
  useEffect(() => {
    // A failed or evicted background context must not be reused on the next visit.
    if (!active && error) props.onDiscard()
  },[active,error,props.onDiscard])
  useEffect(() => { const r = runtime.current; if (r) { r.terrain.setMode(surface); r.invalidate() } },[surface,ready])
  useLayoutEffect(() => {
    if (props.tool !== 'pan' || props.skillActionDraft) runtime.current?.explorer.suspend()
  },[props.tool,props.skillActionDraft])
  useEffect(() => { const r = runtime.current; if (r) { r.terrain.setExaggeration(exaggeration); r.invalidate() } },[exaggeration,ready])
  useEffect(() => {
    const r = runtime.current
    if (!r) return
    r.quality.setMode(quality);r.resize()
  },[quality,ready])

  return <section className={`three-map-view${active ? ' active' : ''}${exploration !== 'orbit' ? ' exploring' : ''}`} aria-label="3D 地形视图">
    <div className="three-scene-host" ref={host} />
    {active && !ready && !error && <div className="map-3d-loading" role="status"><strong>{mapName} · 3D 地形</strong><span>{load.message}</span><progress max="1" value={load.progress} /></div>}
    {error && <div className="map-region-error" role="alert"><p>{error}</p><div className="map-region-error-actions"><button type="button" disabled={failureKind==='blocked'} onClick={() => {setQuality('light');setRetry(value=>value+1)}}>从流畅档重试 3D</button><button type="button" onClick={()=>props.onOpenFlat()}>切换 2D</button><button type="button" onClick={()=>{void (async()=>{try{await navigator.clipboard.writeText(diagnosticText(diagnostic.current));setCopyResult('诊断已复制')}catch{setCopyResult('复制失败，请截图保存错误信息')}})()}}>复制诊断信息</button></div>{copyResult&&<p role="status">{copyResult}</p>}</div>}
    {active && ready ? <ThreeSettingsDock>
      <div className="three-settings-view">
        <button aria-pressed={exploration === 'orbit'} onClick={() => runtime.current?.explorer.exit()} type="button">战术视角</button>
        <button aria-pressed={exploration !== 'orbit'} onClick={() => { props.onTool('pan'); runtime.current?.explorer.enter() }} type="button">{exploration === 'fly' ? '飞行探索' : '步行探索'}</button>
      </div>
      <div className="three-settings-camera">
        <button type="button" onClick={() => runtime.current?.reset()} title="全图视角（Home）"><i className="fa-solid fa-expand" aria-hidden="true" />全图视角</button>
        <button type="button" onClick={() => runtime.current?.top()} title="垂直俯视（T）"><i className="fa-solid fa-map" aria-hidden="true" />垂直俯视</button>
      </div>
      <div className="three-settings-options">
      <label>显示<select aria-label="3D 显示方式" value={surface} onChange={event => setSurface(event.target.value as typeof surface)}><option value="material">实景材质</option><option value="height">高程设色</option><option value="structure">结构线框</option></select></label>
      <label>高差<select aria-label="高差显示倍数" value={exaggeration} onChange={event => setExaggeration(Number(event.target.value))}><option value="1">真实 ×1</option><option value="1.5">增强 ×1.5</option><option value="2">增强 ×2</option></select></label>
      <label>画质<select aria-label="3D 画质" value={quality} onChange={event => setQuality(event.target.value as QualityMode)}><option value="auto">自动</option><option value="light">流畅</option><option value="balanced">均衡</option><option value="sharp">清晰</option></select></label>
      </div>
      {import.meta.env.DEV && new URLSearchParams(location.search).has('test3d') ? <button type="button" onClick={()=>runtime.current?.renderer.forceContextLoss()}>测试图形上下文丢失</button> : null}
      {perfEnabled ? <button type="button" onClick={()=>{
        const record={lastFrame:JSON.parse(diagnosticText(diagnostic.current)),interaction:frameSamples.current?.summary()}
        void navigator.clipboard.writeText(JSON.stringify(record,null,2)).then(()=>setPerfCopy('性能记录已复制'),()=>setPerfCopy('复制失败'))
      }}>{perfCopy||'复制 3D 性能记录'}</button> : null}
      {props.mobileLayout ? <p className="three-settings-help">{exploration==='orbit'
        ? '单指平移，双指捏合缩放、旋转调整方向、同向上下滑动调整俯仰。'
        : '左侧摇杆移动，滑动画面转向，可同时加速、跳跃。双击跳跃进入飞行；按住上升或下降，双击上升返回步行。'}</p>
        : exploration !== 'orbit' ? <p className="three-settings-help">查看时左键锁定视角，右键或 Esc 释放鼠标后可绘图。WASD 移动，Shift 加速。步行时空格跳跃，双击空格切换飞行。飞行时空格 / E 上升，Ctrl / Q 下降。</p> : null}
    </ThreeSettingsDock> : null}
    {exploration !== 'orbit' && <div className="map-3d-crosshair" aria-hidden="true">+</div>}
    {props.mobileLayout && active && ready && runtime.current && exploration !== 'orbit' &&
      props.tool==='pan' && !props.skillActionDraft &&
      <ExplorerTouchPad camera={runtime.current.explorer} flying={exploration==='fly'} />}
  </section>
}
