import type * as L from 'leaflet'
import * as THREE from 'three'
import type { TrenchScene } from './TrenchScene'
import { GroundOverlayPaths, isGroundRegion, isSupportRange, isZiplinePath, overlayWorldPoint } from './GroundOverlayPaths'
import { distanceAtZoom, zoomAtDistance } from './TacticalViewport'
import { FirstPersonVisibility } from './FirstPersonVisibility'

/** CSS pixels, relative to the map container, regardless of canvas DPR. */
export interface ProjectionViewport {
  width: number; height: number
  left: number; top: number
  offsetX: number; offsetY: number
}

export interface ProjectionCamera {
  camera: THREE.PerspectiveCamera
  terrain: TrenchScene
  target: THREE.Vector3
  focus: (lat: number, lng: number, distance?: number) => void
  bearing: () => number
  setBearing: (degrees: number) => void
  zoom: (factor: number) => void
  zoomLimits: { minDistance: number; maxDistance: number }
  invalidate: () => void
  invalidateViewport: () => void
  isPolygon?: (layer: L.Layer) => boolean
}
interface MarkerDragDriver {
  _newPos: L.Point
  on(type: 'predrag', listener: () => void): void
  off(type: 'predrag', listener: () => void): void
}
type InternalLayer = L.Layer & {
  options: L.PathOptions
  _reset?: () => void; _update?: () => void; _updatePosition?: () => void
  _updatePath?: () => void
  update?: () => void; _updateTransform?: (...args: unknown[]) => void
  _projectLatlngs?: (latlngs: L.LatLng[] | L.LatLng[][], result: L.Point[][], bounds: L.Bounds) => void
  _path?: SVGElement
  _shadow?: HTMLElement
  _source?: InternalLayer
  getElement?: () => Element | undefined
  getLatLng?: () => L.LatLng
  getRadius?: () => number
  dragging?: { _draggable?: MarkerDragDriver }
}
type InternalMap = L.Map & { _rotate: boolean; _rotatePane?: HTMLElement; _sizeChanged: boolean }
const METHODS = ['latLngToLayerPoint', 'latLngToContainerPoint', 'layerPointToLatLng', 'containerPointToLatLng',
  'containerPointToLayerPoint', 'layerPointToContainerPoint', 'getCenter', 'getZoom', 'getBearing', 'setBearing',
  'setView', 'flyTo', 'panTo', 'setZoom', 'zoomIn', 'zoomOut', 'panBy', 'fitBounds', 'flyToBounds',
  'invalidateSize', 'panInside', 'panInsideBounds', '_latLngToNewLayerPoint'] as const
const NO_SCREEN_POINT = -100000
const SETTLE_MS = 120

/** Keep the actual original Leaflet layers, DOM icons, menus and callbacks.
 * Only replace the coordinate/camera adapter for the lifetime of the 3D view.
 * No global Leaflet prototype or application state is changed. */
export class LeafletThreeProjection {
  private readonly saved = new Map<string, { own: boolean; value: unknown }>()
  private readonly layerRestore = new Map<InternalLayer, () => void>()
  private readonly renderers = new Set<InternalLayer>()
  private readonly drawLayers = new Map<InternalLayer, () => void>()
  private readonly screenAnchoredPaths = new Set<InternalLayer>()
  private readonly dragGuards = new Map<InternalLayer, { driver: MarkerDragDriver; guard: () => void }>()
  private readonly restoreGestures: Array<() => void> = []
  private readonly originalCenter: L.LatLng
  private readonly originalZoom: number
  private readonly originalBearing: number
  private readonly originalRotate: boolean
  private readonly panes: Array<{ element: HTMLElement; transform: string; position: L.Point | undefined }> = []
  private readonly paths: GroundOverlayPaths
  private readonly visibility: FirstPersonVisibility
  private readonly frameCamera = new THREE.PerspectiveCamera()
  private readonly frameTarget = new THREE.Vector3()
  private readonly viewProjection = new THREE.Matrix4()
  private readonly paddedProjection = new THREE.Matrix4()
  private readonly pathFrustum = new THREE.Frustum()
  private readonly ndc = new THREE.Vector2()
  private readonly pointInView = new THREE.Vector3()
  private readonly groundRefPlane = new THREE.Plane()
  private readonly viewPoints: THREE.Vector3[] = []
  private dirty = true
  private resizePending = true
  private lastTerrainRevision = -1
  private lastExaggeration = NaN
  private lastBearing: number
  private lastZoom = NaN
  private exploring = false
  private viewport: ProjectionViewport
  private readonly pointTemplate: L.Point
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private settlePending = false
  private movePending = false
  private orbitGesture = false
  private pressHit: { latlng: L.LatLng; point: L.Point } | null = null
  private pressed = false
  private active = true
  private readonly raycaster = new THREE.Raycaster()

  constructor(readonly map: L.Map, private readonly runtime: ProjectionCamera, paths?: GroundOverlayPaths) {
    this.paths = paths ?? new GroundOverlayPaths(runtime.terrain)
    this.visibility = new FirstPersonVisibility(runtime.terrain)
    this.pointTemplate = map.getSize()
    this.viewport = { width: this.pointTemplate.x, height: this.pointTemplate.y, left: 0, top: 0, offsetX: 0, offsetY: 0 }
    runtime.camera.updateMatrixWorld()
    this.snapshotCamera()
    this.originalCenter = map.getCenter().clone(); this.originalZoom = map.getZoom(); this.originalBearing = map.getBearing()
    this.lastBearing = runtime.bearing()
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
      const enabled = handler.enabled(), enable = handler.enable, ownEnable = Object.hasOwn(handler, 'enable')
      handler.disable()
      // Marker/drawing tools may try to re-enable native panning on mouseup.
      // OrbitControls must stay the only owner until we switch back to 2D.
      handler.enable = () => handler
      this.restoreGestures.push(() => {
        if (ownEnable) handler.enable = enable
        else Reflect.deleteProperty(handler, 'enable')
        if (enabled) handler.enable()
      })
    }
    const target = map as unknown as Record<string, unknown>
    for (const name of METHODS) this.saved.set(name, { own: Object.hasOwn(map, name), value: target[name] })
    const override = (name: string, value: unknown) => { target[name] = value }
    override('latLngToLayerPoint', (value: L.LatLngExpression) => this.project(value))
    override('latLngToContainerPoint', (value: L.LatLngExpression) => this.project(value))
    // Leaflet's layout API is non-nullable (tooltips and screen-space handles
    // also use it beyond the terrain). Actual pointer input uses pick() instead.
    override('layerPointToLatLng', (value: L.PointExpression) => this.layoutUnproject(value))
    override('containerPointToLatLng', (value: L.PointExpression) => this.layoutUnproject(value))
    override('containerPointToLayerPoint', (value: L.PointExpression) => this.asPoint(value))
    override('layerPointToContainerPoint', (value: L.PointExpression) => this.asPoint(value))
    override('_latLngToNewLayerPoint', (value: L.LatLngExpression) => this.project(value))
    override('getCenter', () => { const [lat, lng] = runtime.terrain.toLatLng(this.frameTarget); return this.latlng(lat, lng) })
    override('getZoom', () => this.zoomLevel())
    override('getBearing', runtime.bearing)
    override('setBearing', (value: number) => { runtime.setBearing(value); return map })
    override('invalidateSize', () => {
      // Do not run Leaflet's native auto-pan on an already projected pane.
      // In 3D both the resize and its events belong to the next scene frame.
      this.resizePending = true; runtime.invalidateViewport(); return map
    })
    // Leaflet enforces maxBounds on moveend and setMaxBounds using its native
    // 2D zoom. In a projected view that can send a panTo back to the 3D camera.
    // Keep the bounds config and moveend notifications; restore the guard in 2D.
    override('panInsideBounds', () => map)
    const setView = (value: L.LatLngExpression, zoom?: number) => {
      const ll = this.asLatLng(value)
      if (!Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return map
      const distance = zoom == null ? undefined : distanceAtZoom(this.frameCamera, this.viewport.height, runtime.terrain.metersPerMapUnit, zoom)
      if (distance != null && (!Number.isFinite(distance) || distance <= 0)) return map
      runtime.focus(ll.lat, ll.lng, distance); return map
    }
    override('setView', setView); override('flyTo', setView)
    // panTo's second argument is a PanOptions object, never a zoom level.
    override('panTo', (value: L.LatLngExpression) => setView(value))
    override('panInside', (value: L.LatLngExpression, options: L.PanInsideOptions = {}) => {
      // Leaflet focuses a marker on mousedown, before dragstart. Its native
      // pixel bounds still describe the last 2D view, not the orbit camera.
      if (this.exploring) return map
      const p = this.project(value)
      const { offsetX, offsetY, width, height } = this.viewport
      const tl = this.asPoint(options.paddingTopLeft ?? options.padding ?? [0, 0])
      const br = this.asPoint(options.paddingBottomRight ?? options.padding ?? [0, 0])
      // Keep a partially visible icon under the pointer, but still allow
      // keyboard focus to bring a fully off-screen marker into view.
      if (p.x + br.x >= offsetX && p.x - tl.x <= offsetX + width &&
          p.y + br.y >= offsetY && p.y - tl.y <= offsetY + height) return map
      return setView(value)
    })
    override('setZoom', (value: number) => setView(map.getCenter(), value))
    override('zoomIn', (delta = 1) => { runtime.zoom(2 ** -delta); return map })
    override('zoomOut', (delta = 1) => { runtime.zoom(2 ** delta); return map })
    this.bindZoomButtons()
    override('panBy', (value: L.PointExpression) => {
      const p = this.asPoint(value), { width, height, offsetX, offsetY } = this.viewport
      const ll = this.pick([offsetX + width / 2 + p.x, offsetY + height / 2 + p.y])
      if (ll) runtime.focus(ll.lat, ll.lng)
      return map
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
    map.on('layerremove', this.onLayerRemove)
    map.eachLayer(layer => this.adaptLayer(layer as InternalLayer))
  }

  // Leaflet's zoom buttons check the parked 2D map._zoom before calling
  // zoomIn/zoomOut. Keep the same controls, but gate them on orbit distance.
  private bindZoomButtons(): void {
    const { map, runtime } = this
    const bar = map.zoomControl?.getContainer()
    if (!bar) return
    for (const direction of ['in', 'out'] as const) {
      const button = bar.querySelector<HTMLElement>('.leaflet-control-zoom-' + direction)
      if (!button) continue
      const original = button.classList.contains('leaflet-disabled')
      const setDisabled = (disabled: boolean) => {
        if (button.classList.contains('leaflet-disabled') === disabled) return
        button.classList.toggle('leaflet-disabled', disabled)
        button.setAttribute('aria-disabled', String(disabled))
      }
      const atLimit = () => {
        const distance = runtime.camera.position.distanceTo(runtime.target)
        const { minDistance, maxDistance } = runtime.zoomLimits
        return direction === 'in' ? distance <= minDistance + 1e-6 : distance >= maxDistance - 1e-6
      }
      const sync = () => setDisabled(atLimit())
      const click = (event: MouseEvent) => {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (this.exploring || atLimit()) return
        const step = (map.options.zoomDelta ?? 1) * (event.shiftKey ? 3 : 1)
        if (direction === 'in') map.zoomIn(step)
        else map.zoomOut(step)
        sync()
        if (event.detail > 0) map.getContainer().focus({ preventScroll: true })
      }
      button.addEventListener('click', click, { capture: true })
      // Leaflet also rewrites disabled state on its own zoom notifications.
      const events = ['move', 'zoomend', 'zoomlevelschange']
      for (const name of events) map.on(name, sync)
      sync()
      this.restoreGestures.push(() => {
        button.removeEventListener('click', click, { capture: true })
        for (const name of events) map.off(name, sync)
        setDisabled(original)
      })
    }
  }

  private point(x: number, y: number): L.Point { const p = this.pointTemplate.clone(); p.x = x; p.y = y; return p }
  private asPoint(value: L.PointExpression): L.Point { return Array.isArray(value) ? this.point(value[0], value[1]) : this.point(value.x, value.y) }
  private latlng(lat: number, lng: number): L.LatLng { const ll = this.originalCenter.clone(); ll.lat = lat; ll.lng = lng; return ll }
  private asLatLng(value: L.LatLngExpression): L.LatLng { return Array.isArray(value) ? this.latlng(value[0], value[1]) : this.latlng(value.lat, value.lng) }

  private worldPoint(value: L.LatLngExpression): THREE.Vector3 {
    const { terrain } = this.runtime
    if (Array.isArray(value)) return overlayWorldPoint(terrain, value[0], value[1], value[2])
    // Custom spans may omit one or both elevations. Resolve their midpoint
    // between the actual ends, not at the terrain directly beneath the cable.
    const anchors = (value as L.LatLngLiteral & { ziplineAnchors?: L.LatLngLiteral[] }).ziplineAnchors
    if (anchors?.length === 2) {
      const [a, b] = this.paths.zipline(anchors).points
      return a.clone().lerp(b, .5)
    }
    return overlayWorldPoint(terrain, value.lat, value.lng, value.alt)
  }

  project(value: L.LatLngExpression): L.Point {
    const point = this.worldPoint(value)
    const projected = point.applyMatrix4(this.viewProjection)
    if (projected.z > 1 || projected.z < -1 || !Number.isFinite(projected.x + projected.y)) return this.point(NO_SCREEN_POINT, NO_SCREEN_POINT)
    return this.screenPoint(projected)
  }

  private screenPoint(p: THREE.Vector3): L.Point {
    const { width, height, offsetX, offsetY } = this.viewport
    return this.point(offsetX + (p.x + 1) * width / 2, offsetY + (1 - p.y) * height / 2)
  }

  private setRay(value: L.PointExpression): boolean {
    const [x, y] = Array.isArray(value) ? value : [value.x, value.y]
    const { width, height, offsetX, offsetY } = this.viewport
    if (!Number.isFinite(x + y) || x === NO_SCREEN_POINT || width < 2 || height < 2) return false
    this.ndc.set((x - offsetX) / width * 2 - 1, 1 - (y - offsetY) / height * 2)
    this.raycaster.setFromCamera(this.ndc, this.frameCamera)
    return true
  }

  private pickWorld(value: L.PointExpression): THREE.Vector3 | null {
    if (!this.setRay(value)) return null
    return this.groundHit()
  }

  private groundHit(): THREE.Vector3 | null {
    const hit = this.runtime.terrain.raycastSurface(this.raycaster.ray)
    if (!hit) return null
    const depth = -this.pointInView.copy(hit).applyMatrix4(this.frameCamera.matrixWorldInverse).z
    return depth < this.frameCamera.near || depth > this.frameCamera.far ? null : hit
  }

  pickWorldAtClient(clientX: number, clientY: number): THREE.Vector3 | null {
    // Only the orbit press needs the visible model surface. Keep drawing,
    // measurement and live pointer moves on the cheap ground-only path.
    if (!this.setRay([clientX - this.viewport.left, clientY - this.viewport.top])) return null
    const ground = this.groundHit()
    const { terrain } = this.runtime
    const hits: THREE.Intersection[] = []
    const {origin,direction} = this.raycaster.ray
    const forward = -this.pointInView.copy(direction).transformDirection(this.frameCamera.matrixWorldInverse).z
    const caster = new THREE.Raycaster(origin,direction,this.frameCamera.near/forward,
      ground ? origin.distanceTo(ground) : this.frameCamera.far/forward)
    terrain.root.traverseVisible(object => {
      if (object instanceof THREE.Mesh && object !== terrain.terrainMesh) object.raycast(caster,hits)
    })
    let closest = ground
    for (const hit of hits) {
      if (hit.distance >= caster.far) continue
      caster.far = hit.distance
      closest = hit.point
    }
    return closest
  }

  pick(value: L.PointExpression): L.LatLng | null {
    const hit = this.pickWorld(value)
    if (!hit) return null
    const [lat, lng] = this.runtime.terrain.toLatLng(hit)
    return this.latlng(lat, lng)
  }

  private layoutUnproject(value: L.PointExpression): L.LatLng {
    const hit = this.pick(value)
    if (hit) return hit
    if (!this.setRay(value)) return this.latlng(this.originalCenter.lat, this.originalCenter.lng)
    // UI-only fallback along the screen ray, not a tactical placement. This
    // keeps Leaflet's internal layout calls finite at the edge of the terrain.
    const normal = this.pointInView.set(0, 0, -1).transformDirection(this.frameCamera.matrixWorld)
    this.groundRefPlane.setFromNormalAndCoplanarPoint(normal, this.frameTarget)
    const point = this.raycaster.ray.intersectPlane(this.groundRefPlane, new THREE.Vector3()) ?? this.raycaster.ray.at(1, new THREE.Vector3())
    const [lat, lng] = this.runtime.terrain.toLatLng(point)
    return this.latlng(lat, lng)
  }

  private zoomLevel(focus = this.frameTarget): number {
    const distance = Math.max(1, this.frameCamera.position.distanceTo(focus))
    return zoomAtDistance(this.frameCamera, this.viewport.height, this.runtime.terrain.metersPerMapUnit, distance)
  }

  private onLayerAdd = (event: L.LayerEvent) => { this.adaptLayer(event.layer as InternalLayer); this.dirty = true; this.runtime.invalidate() }

  private onLayerRemove = ({ layer }: L.LayerEvent) => {
    const value = layer as InternalLayer
    this.layerRestore.get(value)?.(); this.layerRestore.delete(value)
    this.drawLayers.delete(value); this.renderers.delete(value); this.screenAnchoredPaths.delete(value)
    const drag = this.dragGuards.get(value)
    if (drag) { drag.driver.off('predrag', drag.guard); this.dragGuards.delete(value) }
    this.runtime.invalidate()
  }

  private syncDragGuard(layer: InternalLayer): void {
    const driver = layer.dragging?._draggable, previous = this.dragGuards.get(layer)
    if (previous?.driver === driver) return
    if (previous) { previous.driver.off('predrag', previous.guard); this.dragGuards.delete(layer) }
    if (!driver || !layer.getLatLng) return
    const guard = () => {
      if (!this.pick(driver._newPos)) driver._newPos = this.project(layer.getLatLng!())
    }
    driver.on('predrag', guard); this.dragGuards.set(layer, { driver, guard })
  }

  private updateVisibility(layer: InternalLayer, exploring: boolean): void {
    if (!layer.getLatLng) return
    const element = layer.getElement?.()
    if (!element) return
    const source = layer._source?.getLatLng ? layer._source : layer
    let blocked = false
    if (exploring) {
      const location = source.getLatLng!()
      if (location) {
        const anchor = this.worldPoint(location), eye = this.frameCamera.position
        // Do not ray-test markers outside the padded frustum or behind fog.
        blocked = !this.pathFrustum.containsPoint(anchor) || eye.distanceToSquared(anchor) > 700 ** 2
        if (!blocked) {
          if (location.alt == null && !('ziplineAnchors' in location)) anchor.y += .45
          blocked = this.visibility.blocked(source, eye, anchor)
        }
      }
    }
    element.classList.toggle('three-occluded',blocked)
    layer._shadow?.classList.toggle('three-occluded',blocked)
  }

  private adaptLayer(layer: InternalLayer): void {
    if (this.layerRestore.has(layer)) return
    const originalProject = layer._projectLatlngs, originalTransform = layer._updateTransform
    const ownProject = Object.hasOwn(layer, '_projectLatlngs'), ownTransform = Object.hasOwn(layer, '_updateTransform')
    const originalPathUpdate = layer._path && isSupportRange(layer) ? layer._updatePath : undefined
    const ownPathUpdate = Object.hasOwn(layer, '_updatePath')
    if ((layer.options as L.PathOptions).className === 'unit-fire-line-path') this.screenAnchoredPaths.add(layer)
    if (originalTransform) { layer._updateTransform = () => {}; this.renderers.add(layer) }
    if (originalPathUpdate && isSupportRange(layer)) {
      // Leaflet's default Circle draws a screen-space ellipse (or a circle in
      // CRS.Simple). Retain its original styles and lifecycle, replacing only
      // the SVG geometry while the map is in 3D.
      layer._updatePath = () => {
        if (this.exploring || !layer._path) return
        const path = this.paths.circle(layer), result: L.Point[][] = []
        if (path && this.pathFrustum.intersectsBox(path.bounds)) this.projectPath(path.points, true, result)
        const ring = result[0]
        const coord = (value: number) => Math.round(value * 100) / 100
        const d = ring?.map((p, i) => `${i ? 'L' : 'M'}${coord(p.x)} ${coord(p.y)}`).join('')
        layer._path.setAttribute('d', d ? `${d}z` : 'M0 0')
      }
    }
    if (originalProject) {
      layer._projectLatlngs = (latlngs, result, bounds) => {
        if (!latlngs.length) return
        if (!('lat' in latlngs[0])) {
          for (const ring of latlngs as L.LatLng[][]) layer._projectLatlngs!(ring, result, bounds)
          return
        }
        const ring = latlngs as L.LatLng[]
        const options = layer.options as L.PathOptions & { measureHeights?: [number | null, number | null] }
        const measure = String(options.className ?? '').split(' ').includes('map-measure-line')
        const region = isGroundRegion(options.className)
        const zipline = isZiplinePath(options.className)
        const closed = !measure && !zipline && (region || (this.runtime.isPolygon?.(layer) ?? Boolean(options.fill)))
        let points: readonly THREE.Vector3[]
        if (measure) {
          // Measurement is a chord between endpoints, never a terrain-following
          // route. Height exaggeration affects display only, not its metric.
          points = [ring[0], ring[ring.length - 1]].map((endpoint, index) => {
            const point = this.runtime.terrain.toWorld(endpoint.lat, endpoint.lng)
            const height = options.measureHeights?.[index]
            if (height != null && Number.isFinite(height)) point.y = height * this.runtime.terrain.exaggeration
            return point
          })
        } else {
          const path = zipline ? this.paths.zipline(ring) : this.paths.sample(ring, closed, region ? 1 : 6)
          if (!this.pathFrustum.intersectsBox(path.bounds)) return
          points = path.points
        }
        this.projectPath(points, closed, result, bounds)
      }
    }
    if (layer._reset && (originalProject || layer._path)) this.drawLayers.set(layer, () => layer._reset!())
    else if (layer.update || layer._updatePosition) this.drawLayers.set(layer, () => {
      if (layer.update) layer.update()
      else layer._updatePosition?.()
      if (layer.dragging || this.dragGuards.has(layer)) this.syncDragGuard(layer)
    })
    this.syncDragGuard(layer)
    // setIcon() can replace Leaflet's drag driver without adding a new layer.
    const refreshDragGuard = layer.dragging ? () => this.syncDragGuard(layer) : undefined
    if (refreshDragGuard) layer.on('dragstart', refreshDragGuard)
    const popup = layer as unknown as { options: { autoPan?: boolean } }
    const autoPan = popup.options.autoPan
    if (autoPan != null) popup.options.autoPan = false
    this.layerRestore.set(layer, () => {
      this.updateVisibility(layer, false)
      if (refreshDragGuard) layer.off('dragstart', refreshDragGuard)
      if (originalProject) { if (ownProject) layer._projectLatlngs = originalProject; else delete layer._projectLatlngs }
      if (originalTransform) { if (ownTransform) layer._updateTransform = originalTransform; else delete layer._updateTransform }
      if (originalPathUpdate) { if (ownPathUpdate) layer._updatePath = originalPathUpdate; else delete layer._updatePath }
      if (autoPan != null) popup.options.autoPan = autoPan
    })
  }

  private projectPath(points: readonly THREE.Vector3[], closed: boolean, result: L.Point[][], bounds?: L.Bounds): void {
    const camera = this.frameCamera, near = -camera.near, view = this.viewPoints
    for (let i = 0; i < points.length; i++) (view[i] ??= new THREE.Vector3()).copy(points[i]).applyMatrix4(camera.matrixWorldInverse)
    const screen = (value: THREE.Vector3) => {
      const p = this.screenPoint(this.pointInView.copy(value).applyMatrix4(camera.projectionMatrix))
      bounds?.extend(p); return p
    }
    const cross = (a: THREE.Vector3, b: THREE.Vector3) => screen(this.pointInView.copy(a).lerp(b, (near-a.z)/(b.z-a.z)))
    if (closed) {
      const clipped: L.Point[] = []
      for (let i = 0; i < points.length; i++) {
        const a = view[(i + points.length - 1) % points.length], b = view[i]
        if ((a.z <= near) !== (b.z <= near)) clipped.push(cross(a,b))
        if (b.z <= near) clipped.push(screen(b))
      }
      if (clipped.length >= 3) result.push(clipped)
    } else {
      let projected: L.Point[] = []
      for (let i = 0; i + 1 < points.length; i++) {
        const a = view[i], b = view[i+1], insideA = a.z <= near, insideB = b.z <= near
        if (insideA && !projected.length) projected.push(screen(a))
        if (insideB) { if (!insideA) projected.push(cross(a,b)); projected.push(screen(b)) }
        else if (insideA) { projected.push(cross(a,b)); result.push(projected); projected = [] }
      }
      if (projected.length > 1) result.push(projected)
    }
  }

  private snapshotCamera(): void {
    const { camera } = this.runtime
    this.frameCamera.matrixWorld.copy(camera.matrixWorld)
    this.frameCamera.position.setFromMatrixPosition(camera.matrixWorld)
    this.frameTarget.copy(this.runtime.target)
    this.frameCamera.matrixWorldInverse.copy(camera.matrixWorldInverse)
    this.frameCamera.projectionMatrix.copy(camera.projectionMatrix)
    this.frameCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
    this.frameCamera.near = camera.near; this.frameCamera.far = camera.far
    this.viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    // Keep a margin for strokes and Leaflet's clipping/tooltip padding at the edges.
    const padded = this.paddedProjection.copy(this.viewProjection).elements
    for (let i = 0; i < 16; i += 4) { padded[i] *= .8; padded[i+1] *= .8 }
    this.pathFrustum.setFromProjectionMatrix(this.paddedProjection)
  }

  /** Commit one view for native layers, ground input and the WebGL frame. */
  update(viewport = this.viewport, exploring = false): void {
    if (!this.active) return
    const { camera, terrain } = this.runtime
    camera.updateMatrixWorld()
    const cameraChanged = !this.frameCamera.matrixWorld.equals(camera.matrixWorld) || !this.frameTarget.equals(this.runtime.target)
    const opticsChanged = !this.frameCamera.projectionMatrix.equals(camera.projectionMatrix)
    const viewportChanged = viewport.width !== this.viewport.width || viewport.height !== this.viewport.height ||
      viewport.offsetX !== this.viewport.offsetX || viewport.offsetY !== this.viewport.offsetY
    const wasExploring = this.exploring, pendingResize = this.resizePending
    this.exploring = exploring; this.viewport = viewport; this.resizePending = false
    if (cameraChanged || opticsChanged) this.snapshotCamera()
    let resize: { oldSize: L.Point; newSize: L.Point } | undefined
    if (pendingResize || viewportChanged) {
      const oldSize = this.map.getSize()
      ;(this.map as InternalMap)._sizeChanged = true
      const newSize = this.map.getSize()
      if (oldSize.x !== newSize.x || oldSize.y !== newSize.y) resize = { oldSize, newSize }
    }
    const groundChanged = terrain.displayRevision !== this.lastTerrainRevision || terrain.exaggeration !== this.lastExaggeration
    const bearing = this.runtime.bearing()
    const bearingChanged = Math.abs(((bearing - this.lastBearing + 540) % 360) - 180) > .001
    if (this.dirty || resize || viewportChanged || cameraChanged || opticsChanged || groundChanged || bearingChanged || wasExploring !== exploring) {
      if (this.dirty || resize || viewportChanged) for (const layer of this.renderers) layer._update?.()
      for (const [layer, draw] of this.drawLayers) {
        if (exploring && (isGroundRegion(layer.options.className) || isSupportRange(layer) || isZiplinePath(layer.options.className))) continue
        draw()
        if (exploring || wasExploring) this.updateVisibility(layer, exploring)
      }
      this.dirty = false; this.lastTerrainRevision = terrain.displayRevision; this.lastExaggeration = terrain.exaggeration
      if (bearingChanged) { this.lastBearing = bearing; this.map.fire('rotate', { projected: true }) }
      // The shared gun-line UI uses zoom/rotate to keep its arrow offset in px.
      // Only send the live zoom notification if such a path is actually shown.
      else if (!resize && this.screenAnchoredPaths.size && (cameraChanged || viewportChanged || opticsChanged || groundChanged)) this.map.fire('zoom', { projected: true })
      if (cameraChanged || viewportChanged || opticsChanged || groundChanged || bearingChanged) this.map.fire('move', { projected: true })
      if (resize) this.map.fire('resize', resize)
      if (cameraChanged || bearingChanged || opticsChanged || (!Number.isFinite(this.lastZoom) && !this.movePending)) {
        this.movePending = true
        this.queueSettle()
      }
    }
    if (this.settlePending && !this.orbitGesture) {
      this.settlePending = false; this.movePending = false
      const zoom = this.zoomLevel()
      if (!Number.isFinite(this.lastZoom) || Math.abs(zoom - this.lastZoom) > .002) { this.lastZoom = zoom; this.map.fire('zoomend') }
      this.map.fire('moveend')
    }
  }

  private queueSettle(): void {
    if (!this.active || this.orbitGesture) return
    clearTimeout(this.settleTimer); this.settlePending = false
    this.settleTimer = setTimeout(() => { this.settlePending = true; this.runtime.invalidate() }, SETTLE_MS)
  }
  beginGesture(): void { this.orbitGesture = true; clearTimeout(this.settleTimer); this.settlePending = false }
  endGesture(): void { this.orbitGesture = false; if (this.movePending) this.queueSettle() }
  cancelPointer(): void { this.pressed = false; this.pressHit = null }

  /** Forward empty-ground input to the original drawing/route/measure handlers. */
  forward(type: 'mousedown' | 'mousemove' | 'mouseup' | 'click' | 'contextmenu', event: MouseEvent): boolean {
    if (type === 'mousemove' && !this.map.listens(type)) return false
    const point = this.point(event.clientX - this.viewport.left, event.clientY - this.viewport.top)
    const latlng = this.pick(point)
    let hit = latlng ? { latlng, point } : null
    if (type === 'mousedown') { this.pressed = Boolean(hit); this.pressHit = hit }
    if (type === 'mousemove' && this.pressed && hit) this.pressHit = hit
    // Finish an existing drag at its last valid position if the pointer left
    // the terrain. Never synthesize a new click/placement on a ray miss.
    if (type === 'mouseup') { hit ??= this.pressHit; this.pressed = false; this.pressHit = null }
    if (!hit) {
      if (type === 'contextmenu') this.map.fire(type, { originalEvent: event })
      return false
    }
    this.map.fire(type, { latlng: hit.latlng, containerPoint: hit.point, layerPoint: hit.point.clone(), originalEvent: event })
    return true
  }

  dispose(): void {
    if (!this.active) return
    this.runtime.camera.updateMatrixWorld()
    this.snapshotCamera() // The explorer may have just restored the orbit view.
    // After panning over slopes the orbit target can be above or below the
    // ground. Match the position and scale of the terrain at screen center.
    const { width, height, offsetX, offsetY } = this.viewport
    const hit = this.pickWorld([offsetX + width / 2, offsetY + height / 2])
    const focus = hit && hit.distanceTo(this.frameTarget) > .001 ? hit : this.frameTarget
    const [lat, lng] = this.runtime.terrain.toLatLng(focus)
    const center = Number.isFinite(lat + lng) ? this.latlng(lat, lng) : this.originalCenter
    const zoom = this.zoomLevel(focus), bearing = this.map.getBearing()
    this.active = false; clearTimeout(this.settleTimer)
    this.map.off('layeradd', this.onLayerAdd); this.map.off('layerremove', this.onLayerRemove)
    this.layerRestore.forEach(restore => restore()); this.layerRestore.clear()
    this.drawLayers.clear(); this.renderers.clear(); this.screenAnchoredPaths.clear()
    this.dragGuards.forEach(({ driver, guard }) => driver.off('predrag', guard)); this.dragGuards.clear()
    const target = this.map as unknown as Record<string, unknown>
    this.saved.forEach((entry, name) => { if (entry.own) target[name] = entry.value; else delete target[name] })
    ;(this.map as InternalMap)._rotate = this.originalRotate
    for (const pane of this.panes) { pane.element.style.transform = pane.transform; (pane.element as HTMLElement & { _leaflet_pos?: L.Point })._leaflet_pos = pane.position }
    this.restoreGestures.forEach(restore => restore())
    if ((this.map as unknown as { _loaded?: boolean })._loaded !== false && this.map.getContainer().isConnected) {
      ;(this.map as InternalMap)._sizeChanged = true
      this.map.setBearing(Number.isFinite(bearing) ? bearing : this.originalBearing)
      this.restoreFlatView(center, Number.isFinite(zoom) ? zoom : this.originalZoom)
    }
  }

  private restoreFlatView(center: L.LatLng, zoom: number): void {
    const { map } = this
    const { zoomSnap, maxBounds } = map.options
    const reset = { animate: false, reset: true }
    try {
      // At overview scale Leaflet would recenter even a valid focus to fit
      // the whole viewport in maxBounds. Allow only this extra footprint.
      if (maxBounds && 'contains' in maxBounds && maxBounds.contains(center)) {
        const level = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom))
        const origin = map.project(center, level), half = map.getSize().divideBy(2)
        map.options.maxBounds = maxBounds.pad(0)
          .extend(map.unproject(origin.subtract(half), level))
          .extend(map.unproject(origin.add(half), level))
      }
      map.options.zoomSnap = 0
      map.setView(center, zoom, reset)
    } finally {
      map.options.zoomSnap = zoomSnap
      map.options.maxBounds = maxBounds
    }
  }
}
