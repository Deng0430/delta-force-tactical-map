import type * as L from 'leaflet'
import * as THREE from 'three'
import type { TrenchScene } from './TrenchScene'

export interface ProjectionCamera {
  camera: THREE.PerspectiveCamera
  terrain: TrenchScene
  target: THREE.Vector3
  focus: (lat: number, lng: number, distance?: number) => void
  bearing: () => number
  setBearing: (degrees: number) => void
  zoom: (factor: number) => void
  invalidate: () => void
}
type InternalLayer = L.Layer & {
  _reset?: () => void; _update?: () => void; _updatePosition?: () => void
  update?: () => void; _updateTransform?: (...args: unknown[]) => void
  _projectLatlngs?: (latlngs: L.LatLng[] | L.LatLng[][], result: L.Point[][], bounds: L.Bounds) => void
  _path?: SVGElement; _container?: HTMLElement | SVGElement
}
type InternalMap = L.Map & { _rotate: boolean; _rotatePane?: HTMLElement }
const METHODS = ['latLngToLayerPoint', 'latLngToContainerPoint', 'layerPointToLatLng', 'containerPointToLatLng',
  'containerPointToLayerPoint', 'layerPointToContainerPoint', 'getCenter', 'getZoom', 'getBearing', 'setBearing',
  'setView', 'flyTo', 'panTo', 'setZoom', 'zoomIn', 'zoomOut', 'panBy', 'fitBounds', 'flyToBounds', '_latLngToNewLayerPoint'] as const

/** Keep the actual original Leaflet layers, DOM icons, menus and callbacks.
 * Only replace the coordinate/camera adapter for the lifetime of the 3D view.
 * No global Leaflet prototype or application state is changed. */
export class LeafletThreeProjection {
  private readonly saved = new Map<string, { own: boolean; value: unknown }>()
  private readonly layerRestore = new Map<InternalLayer, () => void>()
  private readonly gestureStates: Array<[L.Handler, boolean]> = []
  private readonly originalCenter: L.LatLng
  private readonly originalZoom: number
  private readonly originalBearing: number
  private readonly originalRotate: boolean
  private readonly panes: Array<{ element: HTMLElement; transform: string; position: L.Point | undefined }> = []
  private dirty = true
  private lastCamera = ''
  private lastZoom = -Infinity
  private viewport: L.Point
  private active = true
  private readonly raycaster = new THREE.Raycaster()

  constructor(readonly map: L.Map, private readonly runtime: ProjectionCamera) {
    this.viewport = map.getSize()
    this.originalCenter = map.getCenter().clone(); this.originalZoom = map.getZoom(); this.originalBearing = map.getBearing()
    const internal = map as InternalMap
    this.originalRotate = internal._rotate
    internal._rotate = false
    const panes = [map.getPane('mapPane'), internal._rotatePane].filter((pane): pane is HTMLElement => Boolean(pane))
    for (const element of panes) {
      const positioned = element as HTMLElement & { _leaflet_pos?: L.Point }
      this.panes.push({ element, transform: element.style.transform, position: positioned._leaflet_pos })
      positioned._leaflet_pos = this.point(0, 0); element.style.transform = 'translate3d(0px,0px,0px)'
    }
    for (const handler of [map.dragging, map.scrollWheelZoom, map.doubleClickZoom, map.touchZoom, map.boxZoom, map.keyboard]) {
      this.gestureStates.push([handler, handler.enabled()]); handler.disable()
    }
    const target = map as unknown as Record<string, unknown>
    for (const name of METHODS) this.saved.set(name, { own: Object.hasOwn(map, name), value: target[name] })
    const override = (name: string, value: unknown) => { target[name] = value }
    override('latLngToLayerPoint', (value: L.LatLngExpression) => this.project(value))
    override('latLngToContainerPoint', (value: L.LatLngExpression) => this.project(value))
    override('layerPointToLatLng', (value: L.PointExpression) => this.unproject(value))
    override('containerPointToLatLng', (value: L.PointExpression) => this.unproject(value))
    override('containerPointToLayerPoint', (value: L.PointExpression) => this.asPoint(value))
    override('layerPointToContainerPoint', (value: L.PointExpression) => this.asPoint(value))
    override('_latLngToNewLayerPoint', (value: L.LatLngExpression) => this.project(value))
    override('getCenter', () => { const [lat, lng] = runtime.terrain.toLatLng(runtime.target); return this.latlng(lat, lng) })
    override('getZoom', () => this.zoomLevel())
    override('getBearing', runtime.bearing)
    override('setBearing', (value: number) => { runtime.setBearing(value); return map })
    const setView = (value: L.LatLngExpression, zoom?: number) => {
      const ll = this.asLatLng(value)
      const size = map.getSize()
      const distance = zoom == null ? undefined : size.y * 4.6875 / (2 * Math.tan(THREE.MathUtils.degToRad(runtime.camera.fov / 2)) * 2 ** zoom)
      runtime.focus(ll.lat, ll.lng, distance); return map
    }
    override('setView', setView); override('flyTo', setView); override('panTo', setView)
    override('setZoom', (value: number) => setView(map.getCenter(), value))
    override('zoomIn', (delta = 1) => { runtime.zoom(2 ** -delta); return map })
    override('zoomOut', (delta = 1) => { runtime.zoom(2 ** delta); return map })
    override('panBy', (value: L.PointExpression) => {
      const p = this.asPoint(value), size = map.getSize(), ll = this.unproject([size.x / 2 + p.x, size.y / 2 + p.y])
      runtime.focus(ll.lat, ll.lng); return map
    })
    const fit = (value: L.LatLngBoundsExpression) => {
      // Reuse Leaflet's original bounds normalization and zoom calculation.
      const getBoundsZoom = map.getBoundsZoom(value)
      const points = value as unknown as { getCenter?: () => L.LatLng }
      if (points.getCenter) return setView(points.getCenter(), getBoundsZoom)
      const pair = value as [L.LatLngExpression, L.LatLngExpression]
      const a = this.asLatLng(pair[0]), b = this.asLatLng(pair[1])
      return setView([ (a.lat + b.lat) / 2, (a.lng + b.lng) / 2 ], getBoundsZoom)
    }
    override('fitBounds', fit); override('flyToBounds', fit)
    map.on('layeradd', this.onLayerAdd)
    map.eachLayer(layer => this.adaptLayer(layer as InternalLayer))
    this.update(true)
  }

  private point(x: number, y: number): L.Point { const p = this.viewport.clone(); p.x = x; p.y = y; return p }
  private asPoint(value: L.PointExpression): L.Point { return Array.isArray(value) ? this.point(value[0], value[1]) : this.point(value.x, value.y) }
  private latlng(lat: number, lng: number): L.LatLng { const ll = this.originalCenter.clone(); ll.lat = lat; ll.lng = lng; return ll }
  private asLatLng(value: L.LatLngExpression): L.LatLng { return Array.isArray(value) ? this.latlng(value[0], value[1]) : this.latlng(value.lat, value.lng) }

  project(value: L.LatLngExpression): L.Point {
    const ll = this.asLatLng(value), world = this.runtime.terrain.toWorld(ll.lat, ll.lng, .22)
    const projected = world.project(this.runtime.camera), size = this.viewport
    if (projected.z > 1 || projected.z < -1) return this.point(-100000, -100000)
    return this.point((projected.x + 1) * size.x / 2, (1 - projected.y) * size.y / 2)
  }

  unproject(value: L.PointExpression): L.LatLng {
    const p = this.asPoint(value), size = this.viewport
    this.raycaster.setFromCamera(new THREE.Vector2(p.x / size.x * 2 - 1, 1 - p.y / size.y * 2), this.runtime.camera)
    const hit = this.runtime.terrain.raycastSurface(this.raycaster.ray)
    if (hit) { const ll = this.runtime.terrain.toLatLng(hit); return this.latlng(ll[0], ll[1]) }
    return this.map.getCenter()
  }

  private zoomLevel(): number {
    const { camera, target } = this.runtime, distance = Math.max(1, camera.position.distanceTo(target))
    return Math.log2(this.viewport.y * 4.6875 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * distance))
  }

  private onLayerAdd = (event: L.LayerEvent) => { this.adaptLayer(event.layer as InternalLayer); this.dirty = true; this.runtime.invalidate() }

  private adaptLayer(layer: InternalLayer): void {
    if (this.layerRestore.has(layer)) return
    const originalProject = layer._projectLatlngs, originalTransform = layer._updateTransform
    if (originalTransform) layer._updateTransform = () => {}
    if (originalProject) {
      layer._projectLatlngs = (latlngs, result, bounds) => {
        if (!latlngs.length) return
        if (!('lat' in latlngs[0])) {
          for (const ring of latlngs as L.LatLng[][]) layer._projectLatlngs!(ring, result, bounds)
          return
        }
        const ring = latlngs as L.LatLng[], viewPoints: THREE.Vector3[] = []
        const closed = Boolean((layer.options as L.PathOptions).fill)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length]
          const steps = i === ring.length - 1 && !closed ? 1 : Math.min(100, Math.max(1, Math.ceil(Math.hypot(a.lat - b.lat, a.lng - b.lng) * 4.6875 / 6)))
          for (let j = 0; j < steps; j++) {
            const point = this.runtime.terrain.toWorld(a.lat + (b.lat - a.lat) * j / steps, a.lng + (b.lng - a.lng) * j / steps, .22)
            viewPoints.push(point.applyMatrix4(this.runtime.camera.matrixWorldInverse))
          }
        }
        const near = -this.runtime.camera.near * 2, size = this.viewport
        const screen = (view: THREE.Vector3) => {
          const ndc = view.clone().applyMatrix4(this.runtime.camera.projectionMatrix)
          const point = this.point((ndc.x+1)*size.x/2,(1-ndc.y)*size.y/2)
          bounds.extend(point); return point
        }
        const intersect = (a: THREE.Vector3,b: THREE.Vector3) => a.clone().lerp(b,(near-a.z)/(b.z-a.z))
        if (closed) {
          const clipped: THREE.Vector3[] = []
          for (let i=0;i<viewPoints.length;i++) {
            const a = viewPoints[(i+viewPoints.length-1)%viewPoints.length], b=viewPoints[i]
            if ((a.z<=near)!==(b.z<=near)) clipped.push(intersect(a,b))
            if (b.z<=near) clipped.push(b)
          }
          if (clipped.length) result.push(clipped.map(screen))
        } else {
          let points: L.Point[] = []
          for (let i=0;i<viewPoints.length-1;i++) {
            const a=viewPoints[i], b=viewPoints[i+1], insideA=a.z<=near, insideB=b.z<=near
            if (insideA && !points.length) points.push(screen(a))
            if (insideB) { if (!insideA) points.push(screen(intersect(a,b))); points.push(screen(b)) }
            else if (insideA) { points.push(screen(intersect(a,b))); result.push(points); points=[] }
          }
          if (points.length) result.push(points)
        }
      }
    }
    const popup = layer as unknown as { options: { autoPan?: boolean } }
    const autoPan = popup.options.autoPan
    if (autoPan != null) popup.options.autoPan = false
    this.layerRestore.set(layer, () => {
      if (originalProject) layer._projectLatlngs = originalProject
      if (originalTransform) layer._updateTransform = originalTransform
      if (autoPan != null) popup.options.autoPan = autoPan
    })
  }

  /** Screen-space paths are reprojected only when the camera or layers change. */
  update(force = false): void {
    if (!this.active) return
    const { camera } = this.runtime
    camera.updateMatrixWorld()
    const size = this.map.getSize()
    this.viewport = size
    const signature = [...camera.matrixWorld.elements, camera.aspect, camera.fov, this.runtime.terrain.exaggeration, size.x, size.y].join(',')
    if (!force && !this.dirty && signature === this.lastCamera) return
    const cameraChanged = signature !== this.lastCamera
    this.lastCamera = signature; this.dirty = false
    const exploring=this.map.getContainer().classList.contains('three-exploring')
    const hiddenRegion=(layer: InternalLayer)=>exploring && Boolean(layer._path?.classList && ['demo-map-activity','demo-map-capture','demo-map-frontline'].some(name=>layer._path!.classList.contains(name)))
    this.map.eachLayer(value => {
      const layer = value as InternalLayer
      if (hiddenRegion(layer)) return
      if (layer._updateTransform && layer._update) layer._update()
    })
    this.map.eachLayer(value => {
      const layer = value as InternalLayer
      if (hiddenRegion(layer)) return
      if (layer._projectLatlngs && layer._reset) layer._reset()
      else if (layer.update) layer.update()
      else if (layer._updatePosition) layer._updatePosition()
    })
    if (cameraChanged || force) { this.map.fire('rotate'); this.map.fire('move') }
    const zoom = this.zoomLevel()
    if (Math.abs(zoom-this.lastZoom) > .02) { this.lastZoom = zoom; this.map.fire('zoomend') }
  }

  end(): void { if (this.active) { this.update(true); this.map.fire('zoomend'); this.map.fire('moveend') } }

  /** Forward empty-ground input to the original drawing/route/measure handlers. */
  forward(type: string, event: MouseEvent): void {
    const rect = this.map.getContainer().getBoundingClientRect(), containerPoint = this.point(event.clientX - rect.left, event.clientY - rect.top)
    this.map.fire(type, { latlng: this.unproject(containerPoint), containerPoint, layerPoint: containerPoint.clone(), originalEvent: event })
  }

  dispose(): void {
    if (!this.active) return
    const center = this.map.getCenter(), zoom = this.map.getZoom(), bearing = this.map.getBearing()
    this.active = false; this.map.off('layeradd', this.onLayerAdd)
    this.layerRestore.forEach(restore => restore()); this.layerRestore.clear()
    const target = this.map as unknown as Record<string, unknown>
    this.saved.forEach((entry, name) => { if (entry.own) target[name] = entry.value; else delete target[name] })
    ;(this.map as InternalMap)._rotate = this.originalRotate
    for (const pane of this.panes) { pane.element.style.transform = pane.transform; (pane.element as HTMLElement & { _leaflet_pos?: L.Point })._leaflet_pos = pane.position }
    for (const [handler, enabled] of this.gestureStates) if (enabled) handler.enable()
    if ((this.map as unknown as { _loaded?: boolean })._loaded !== false && this.map.getContainer().isConnected) {
      this.map.setBearing(Number.isFinite(bearing) ? bearing : this.originalBearing)
      this.map.setView(center ?? this.originalCenter, Number.isFinite(zoom) ? zoom : this.originalZoom, { animate: false })
      this.map.fire('viewreset')
    }
  }
}
