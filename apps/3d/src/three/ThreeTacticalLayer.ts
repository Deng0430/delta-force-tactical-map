import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type { Feature, FeatureCollection, Position } from 'geojson'
import type { TacticalSelectionMove } from '../../../../packages/core/src/tactical-edits'
import type { MapViewProps } from '../components/MapView'
import type { OperatorTeam, OperatorUnit, TacticalRoute, ToolMode } from '../types'
import { OPERATOR_PROFILES, profileOf } from '../../../2d/src/config/operatorProfiles'
import { operatorSkillsOf } from '../../../2d/src/config/operatorSkills'
import { operatorClassOf, teamOf } from '../../../2d/src/config/operators'
import { MAP_PROPS, POINT_ICON_BASE } from '../../../2d/src/config/pointsStages'
import { buildingUnitOf } from '../../../2d/src/config/buildingUnits'
import { evaluateVehicleRefreshRule, isVehicleRefreshRuleInStage } from '../../../2d/src/utils/vehicleRefreshRuntime'
import { readStageObjectiveValue } from '../../../2d/src/utils/objectiveStates'

type LatLng = [number, number]
export type TacticalHitType = 'point' | 'spawn' | 'prop' | 'vehicle' | 'building' | 'operator' | 'team' | 'route' | 'route-vertex' | 'drawing' | 'drawing-vertex' | 'support' | 'skill' | 'refresh' | 'connection'
export interface TacticalHit {
  type: TacticalHitType
  id: string
  title: string
  latlng: LatLng
  stageId?: string
  index?: number
}
export interface TacticalSelection extends TacticalHit {
  detail?: string
  actions: Array<{ label: string; run: () => void }>
}
export interface ThreeTacticalOptions {
  scene: THREE.Scene
  toWorld: (lat: number, lng: number, lift?: number) => THREE.Vector3
  /** Unexaggerated elevation in metres, used for measurement readouts. */
  heightAt?: (lat: number, lng: number) => number
  invalidate: () => void
  onSelection: (info: TacticalSelection | null) => void
  onOpenFlat?: () => void
}
type Gesture = {
  start: LatLng
  last: LatLng
  points: LatLng[]
  hit: TacticalHit | null
  tool: ToolMode
  moved: boolean
  drawingBefore: string
  eraserFeatures?: Feature[]
}
type UnitData = { uid: string; lat: number | null; lng: number | null; rotation?: number; team?: OperatorTeam; side?: string; name?: string; fireLineEnabled?: boolean; fireLineLength?: number }
type RouteDraft = { source: TacticalHit; points: LatLng[]; parent?: TacticalRoute }
const DRAW_TOOLS = new Set<ToolMode>(['pen', 'line', 'arrow', 'defense', 'rect', 'circle'])
const MOVABLE = new Set<TacticalHitType>(['vehicle', 'building', 'operator', 'team', 'support', 'drawing', 'route-vertex', 'drawing-vertex'])
const ORDER_NAMES = ['机动', '进攻', '侦察', '迂回', '撤退', '护送', '补给', '固守']
const ORDERS: TacticalRoute['orderType'][] = ['move', 'attack', 'recon', 'flank', 'retreat', 'escort', 'resupply', 'hold']
const STATUS_NAMES = ['计划', '待命', '执行中', '完成', '取消']
const STATUSES: TacticalRoute['status'][] = ['planned', 'pending', 'executing', 'completed', 'cancelled']
const EMPTY = '{"type":"FeatureCollection","features":[]}'
function uid(prefix: string): string { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}` }
function distance(a: LatLng, b: LatLng): number { return Math.hypot(a[0] - b[0], a[1] - b[1]) }
function pointSegmentDistance(p: LatLng, a: LatLng, b: LatLng): number {
  const x = b[0] - a[0], y = b[1] - a[1], length = x * x + y * y
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / length)) : 0
  return distance(p, [a[0] + x * t, a[1] + y * t])
}
function asLatLng(p: Position): LatLng { return [p[1], p[0]] }
function asPosition(p: LatLng): Position { return [p[1], p[0]] }
function parseFeatures(value: string | undefined): FeatureCollection {
  try { const fc = JSON.parse(value ?? EMPTY) as FeatureCollection; return fc.type === 'FeatureCollection' && Array.isArray(fc.features) ? fc : { type: 'FeatureCollection', features: [] } } catch { return { type: 'FeatureCollection', features: [] } }
}
function featureId(feature: Feature, index: number): string { return String(feature.properties?.group ?? feature.properties?.uid ?? `feature-${index}`) }
function positionsOf(feature: Feature): LatLng[] {
  const g = feature.geometry
  if (!g) return []
  if (g.type === 'Point') return [asLatLng(g.coordinates)]
  if (g.type === 'LineString' || g.type === 'MultiPoint') return g.coordinates.map(asLatLng)
  if (g.type === 'Polygon' || g.type === 'MultiLineString') return g.coordinates.flat().map(asLatLng)
  if (g.type === 'MultiPolygon') return g.coordinates.flat(2).map(asLatLng)
  return []
}
function centerOf(points: LatLng[]): LatLng { return points.length ? [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length] : [0, 0] }
function mapFeature(feature: Feature, map: (point: LatLng) => LatLng): Feature {
  const copy = structuredClone(feature)
  const walk = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value
    if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number') return asPosition(map(asLatLng(value as Position)))
    return value.map(walk)
  }
  if (copy.geometry && 'coordinates' in copy.geometry) copy.geometry.coordinates = walk(copy.geometry.coordinates) as never
  if (Array.isArray(copy.properties?.defensePath)) copy.properties.defensePath = walk(copy.properties.defensePath)
  return copy
}
function inPolygon(p: LatLng, ring: LatLng[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside
  }
  return inside
}
function circle(center: LatLng, rx: number, ry = rx): LatLng[] { return Array.from({ length: 65 }, (_, i) => [center[0] + Math.sin(i * Math.PI / 32) * ry, center[1] + Math.cos(i * Math.PI / 32) * rx] as LatLng) }

/** A projection adapter over the existing tactical state. All edits use App's
 * callbacks, preserving its stage/round buckets, history and export format. */
export class ThreeTacticalLayer {
  readonly group = new THREE.Group()
  private readonly preview = new THREE.Group()
  private readonly options: ThreeTacticalOptions
  private props: MapViewProps | null = null
  private pickables: THREE.Object3D[] = []
  private readonly sprites: THREE.Sprite[] = []
  private readonly lines: Line2[] = []
  private readonly textureCache = new Map<string, THREE.CanvasTexture>()
  private readonly imageCache = new Map<string, HTMLImageElement>()
  private imageRefresh: ReturnType<typeof setTimeout> | null = null
  private readonly selected = new Map<string, TacticalHit>()
  private gesture: Gesture | null = null
  private draft: RouteDraft | null = null
  private measureStart: LatLng | null = null
  private clipboard: Feature[] = []
  private lastPoint: LatLng = [-128, 128]
  private suppressClick = false
  private active = true
  private disposed = false
  private renderKey = ''
  private camera: THREE.Camera | null = null
  private viewportHeight = 800
  private lastDeleteTick = 0

  constructor(options: ThreeTacticalOptions) {
    this.options = options
    this.group.name = 'tactical-overlays'
    this.preview.name = 'tactical-preview'
    options.scene.add(this.group, this.preview)
    window.addEventListener('keydown', this.onKeyDown)
  }

  get hasDraft(): boolean { return this.draft != null }

  /** Reproject overlays when asynchronous terrain data or vertical scale changes
   * independently of tactical state. */
  refresh(): void {
    this.renderKey = ''
    this.rebuild()
    if (this.draft) this.drawPreview(this.draft.points, '#f8d879')
    if (this.selected.size) this.reportSelection()
  }

  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active; this.group.visible = active; this.preview.visible = active
    if (!active) this.cancel()
    this.options.invalidate()
  }

  update(props: MapViewProps): void {
    const previous = this.props
    this.props = props
    if (previous && (previous.view !== props.view || previous.modeStageId !== props.modeStageId || previous.capturedStageIndex !== props.capturedStageIndex)) {
      this.selected.clear(); this.draft = null; this.measureStart = null; this.options.onSelection(null)
    }
    if (previous && this.gesture && previous.tool !== props.tool) this.cancel()
    if (props.deleteSelectedTick !== this.lastDeleteTick) { this.lastDeleteTick = props.deleteSelectedTick; if (this.active) this.deleteSelection() }
    // The mounted flat editor also owns clearDrawTick. Avoid creating a second
    // history entry; it will publish the cleared shared drawing state to us.
    const key = JSON.stringify([props.view, props.tool, props.layers, props.propVis, props.stages, props.modeData, props.modeStageId, props.capturedStageIndex, props.selectedPoint?.point.name, props.state.drawings, props.state.skillActions, props.state.vehicles, props.operators, props.teams, props.buildings, props.routes, props.fieldSupports, props.connections, props.wargame, props.battleContext, props.pendingConnect, [...this.selected.keys()]])
    if (key !== this.renderKey) { this.renderKey = key; this.rebuild(); if (this.selected.size) this.reportSelection() }
  }

  updateScale(camera: THREE.Camera, height: number): void {
    this.camera = camera; this.viewportHeight = Math.max(1, height)
    const direction = new THREE.Vector3(); camera.getWorldDirection(direction)
    for (const sprite of this.sprites) {
      let unit = 1
      if (camera instanceof THREE.PerspectiveCamera) {
        const depth = Math.max(camera.near * 2, sprite.position.clone().sub(camera.position).dot(direction))
        unit = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth / this.viewportHeight
      } else if (camera instanceof THREE.OrthographicCamera) unit = (camera.top - camera.bottom) / camera.zoom / this.viewportHeight
      sprite.scale.set(unit * Number(sprite.userData.width ?? 70), unit * Number(sprite.userData.height ?? 30), 1)
    }
    for (const line of this.lines) line.material.resolution.set(this.viewportHeight * (camera instanceof THREE.PerspectiveCamera ? camera.aspect : 1.6), this.viewportHeight)
  }

  pick(raycaster: THREE.Raycaster): TacticalHit | null {
    raycaster.params.Line.threshold = 4
    const intersections = raycaster.intersectObjects(this.pickables, false)
    // Editing handles and billboards win over large area polygons underneath.
    const sorted = intersections.sort((a, b) => (Number(b.object.userData.pickPriority ?? 0) - Number(a.object.userData.pickPriority ?? 0)) || a.distance - b.distance)
    return (sorted[0]?.object.userData.hit as TacticalHit | undefined) ?? null
  }

  pointerDown(point: LatLng, hit: TacticalHit | null): boolean {
    const p = this.props
    if (!p || !this.active) return false
    this.lastPoint = point; this.suppressClick = false
    if (this.draft || p.skillActionDraft) return true
    if (p.tool === 'text' || p.tool === 'measure') return true
    if (p.tool === 'pan' && (!hit || !MOVABLE.has(hit.type))) return false
    if ((p.tool === 'pan' || p.tool === 'lasso') && hit && this.isLocked(hit)) return false
    this.gesture = { start: point, last: point, points: [point], hit, tool: p.tool, moved: false, drawingBefore: p.state.drawings[p.view] ?? EMPTY }
    if (p.tool === 'eraser') {
      this.gesture.eraserFeatures = structuredClone(parseFeatures(this.gesture.drawingBefore).features)
      this.eraseAt(point, hit?.type === 'drawing' ? hit.id : undefined)
    }
    if ((p.tool === 'pan' || p.tool === 'lasso') && hit && MOVABLE.has(hit.type)) {
      const key = this.key(hit)
      if (!this.selected.has(key)) { this.selected.clear(); this.selected.set(key, hit); this.reportSelection(); this.rebuild() }
    }
    return true
  }

  pointerMove(point: LatLng): void {
    this.lastPoint = point
    const g = this.gesture, p = this.props
    if (this.draft) { this.drawPreview([...this.draft.points, point], '#f8d879'); return }
    if (!g || !p) return
    const previous = g.last
    g.last = point
    if (distance(g.start, point) > 0.14) g.moved = true
    if (g.tool === 'eraser') {
      const radius = this.pixelRadius(point, p.draw.eraserSize / 2), steps = Math.max(1, Math.min(80, Math.ceil(distance(previous, point) / Math.max(.05, radius * .4))))
      for (let i = 1; i <= steps; i++) this.eraseAt([previous[0] + (point[0] - previous[0]) * i / steps, previous[1] + (point[1] - previous[1]) * i / steps], undefined, false)
      this.rebuild(); this.clearPreview(); this.path(this.preview, circle(point, radius), '#ffe58a', 1.5)
      this.options.invalidate(); return
    }
    if (g.tool === 'pen' || g.tool === 'lasso' || (['line', 'arrow', 'defense'].includes(g.tool) && p.draw.curve === 'freehand')) {
      if (distance(g.points[g.points.length - 1], point) > 0.12) g.points.push(point)
    } else g.points = [g.start, point]
    this.clearPreview()
    if (g.hit && MOVABLE.has(g.hit.type) && (g.tool === 'pan' || (g.tool === 'lasso' && this.selected.has(this.key(g.hit))))) {
      const d: LatLng = [point[0] - g.start[0], point[1] - g.start[1]]
      for (const selected of this.selected.values()) {
        const next: LatLng = [selected.latlng[0] + d[0], selected.latlng[1] + d[1]]
        this.marker(this.preview, next, selected.title, '#ffe58a', undefined, 1)
      }
    } else if (g.tool === 'lasso') this.path(this.preview, [...g.points, g.start], '#ffe58a', 2, 'dashed')
    else if (DRAW_TOOLS.has(g.tool)) for (const feature of this.shapeFeatures(g.tool, g.points, true)) this.renderFeature(feature, 0, this.preview)
    this.options.invalidate()
  }

  pointerUp(point: LatLng): void {
    const g = this.gesture, p = this.props
    this.gesture = null
    if (!g || !p) return
    this.clearPreview()
    this.suppressClick = g.moved || DRAW_TOOLS.has(g.tool) || g.tool === 'eraser' || g.tool === 'lasso'
    // The host forwards a click in this same pointerup handler when stationary.
    // A real drag has no forwarded click, so do not suppress the next gesture.
    queueMicrotask(() => { this.suppressClick = false })
    if (g.hit && MOVABLE.has(g.hit.type) && (g.tool === 'pan' || (g.tool === 'lasso' && this.selected.has(this.key(g.hit))))) {
      if (g.moved) {
        this.moveSelection([point[0] - g.start[0], point[1] - g.start[1]])
        if (g.hit.type === 'route-vertex' || g.hit.type === 'drawing-vertex') {
          const parent: TacticalHit = { ...g.hit, type: g.hit.type === 'route-vertex' ? 'route' : 'drawing', index: undefined, latlng: point }
          this.selected.clear(); this.selected.set(this.key(parent), parent)
          this.reportSelection(); this.rebuild()
        }
      }
      return
    }
    if (g.tool === 'lasso') { this.selectPolygon(g.points); return }
    if (g.tool === 'eraser') { if (g.eraserFeatures) this.commitFeatures(g.eraserFeatures, g.drawingBefore); return }
    if (DRAW_TOOLS.has(g.tool) && g.moved) {
      if (g.points.length < 2) g.points.push(point)
      const features = this.shapeFeatures(g.tool, g.points)
      if (features.length) this.commitFeatures([...parseFeatures(g.drawingBefore).features, ...features], g.drawingBefore)
    }
  }

  click(point: LatLng, hit: TacticalHit | null): void {
    const p = this.props
    if (!p || !this.active) return
    this.lastPoint = point
    if (this.suppressClick) { this.suppressClick = false; return }
    if (p.skillActionDraft) {
      const mode = p.skillActionDraft.skill?.placementMode ?? p.skillActionDraft.tacticalMode?.placementMode
      if ((mode === 'target-unit' || mode === 'ally-unit') && hit?.type === 'operator') p.onSelectSkillTarget(hit.id)
      else if (mode !== 'target-unit' && mode !== 'ally-unit') p.onPlaceSkillAction(point[0], point[1])
      return
    }
    if (this.draft) { this.draft.points.push(point); this.reportDraft(); this.drawPreview(this.draft.points, '#f8d879'); return }
    if (p.tool === 'text') { this.addText(point); return }
    if (p.tool === 'measure') { this.measure(point); return }
    if (p.tool === 'eraser') { if (hit?.type === 'drawing') this.removeDrawings([hit.id]); return }
    if (!hit) { this.selected.clear(); p.onDeleteSelCount(0); this.options.onSelection(null); this.rebuild(); return }
    if (hit.type === 'point') {
      const stage = this.stages.find((s) => s.id === hit.stageId)
      const target = stage?.points.find((entry) => entry.name === hit.id)
      if (target && stage) p.onSelectPoint(target, stage.id)
    } else if (hit.type === 'spawn') {
      const spawn = this.stages.flatMap((s) => s.spawns).find((s) => s.uid === hit.id)
      if (spawn) p.onSpawnSelect({ uid: spawn.uid, stageId: spawn.stageId, side: spawn.side, pos: [spawn.lat, spawn.lng], baseName: spawn.name })
    } else if (hit.type === 'operator' && p.wargame.connectMode) { p.onConnectClick(hit.id); return }
    const resolved = hit.type === 'drawing-vertex' ? { ...hit, type: 'drawing' as const, index: undefined } : hit.type === 'route-vertex' ? { ...hit, type: 'route' as const, index: undefined } : hit
    this.selected.clear(); this.selected.set(this.key(resolved), resolved)
    p.onDeleteSelCount(resolved.type === 'drawing' ? 1 : 0)
    this.reportSelection(); this.rebuild()
  }

  contextMenu(): void {
    if (this.draft) { this.finishRoute(); return }
    if (this.gesture) { this.cancel(); return }
    if (this.props?.skillActionDraft) this.props.onCancelSkillAction()
    else if (this.props?.tool !== 'pan') this.props?.onTool('pan')
    else this.cancel()
  }

  cancel(): void { this.gesture = null; this.draft = null; this.measureStart = null; this.selected.clear(); this.clearPreview(); this.options.onSelection(null); this.props?.onDeleteSelCount(0); this.rebuild() }

  deleteSelection(): void {
    const p = this.props
    if (!p || !this.selected.size) return
    const hits = [...this.selected.values()]
    const drawings = hits.filter((h) => h.type === 'drawing').map((h) => h.id)
    if (drawings.length) this.removeDrawings(drawings)
    const operators = hits.filter((h) => h.type === 'operator').map((h) => h.id)
    if (operators.length) p.onDeleteOperators(operators)
    const vehicles = hits.filter((h) => h.type === 'vehicle').map((h) => h.id)
    if (vehicles.length) p.onDeleteVehicles(vehicles)
    const teams = hits.filter((h) => h.type === 'team').map((h) => h.id)
    if (teams.length) p.onDeleteTeamMarkers(teams)
    for (const hit of hits) {
      if (hit.type === 'building') p.onDeleteBuilding(hit.id)
      else if (hit.type === 'route' || hit.type === 'route-vertex') p.onDeleteRoute(hit.id)
      else if (hit.type === 'support') p.onDeleteFieldSupport(hit.id)
      else if (hit.type === 'skill') p.onDeleteSkillAction(hit.id)
      else if (hit.type === 'connection') p.onRemoveConnection(hit.id)
    }
    this.selected.clear(); this.options.onSelection(null); p.onDeleteSelCount(0); this.rebuild()
  }

  copySelection(cut = false): void {
    const p = this.props
    if (!p) return
    const ids = new Set([...this.selected.values()].filter((h) => h.type === 'drawing').map((h) => h.id))
    this.clipboard = structuredClone(parseFeatures(p.state.drawings[p.view]).features.filter((feature, i) => ids.has(featureId(feature, i))))
    if (cut && this.clipboard.length) this.removeDrawings([...ids])
  }

  pasteSelection(at = this.lastPoint): void {
    const p = this.props
    if (!p || !this.clipboard.length) return
    const center = centerOf(this.clipboard.flatMap(positionsOf)), ids = new Map<string, string>()
    const added = this.clipboard.map((feature, index) => {
      const next = mapFeature(feature, (q) => [q[0] + at[0] - center[0], q[1] + at[1] - center[1]])
      const id = featureId(feature, index)
      if (!ids.has(id)) ids.set(id, uid('draw'))
      next.properties = { ...next.properties, uid: ids.get(id), ...(feature.properties?.group ? { group: ids.get(id) } : {}) }
      return next
    })
    this.commitFeatures([...parseFeatures(p.state.drawings[p.view]).features, ...added])
  }

  finishRoute(): void {
    const d = this.draft, p = this.props
    if (!d || !p) return
    this.draft = null; this.clearPreview()
    if (d.points.length < 2) { this.reportSelection(); return }
    const unit = this.unit(d.source), parent = d.parent
    const route: TacticalRoute = {
      uid: uid('route'), side: unit?.side === 'defense' ? 'defense' : unit?.side === 'attack' ? 'attack' : parent?.side ?? p.view,
      team: unit?.team ?? parent?.team ?? 'A', teamMarkerUid: d.source.type === 'team' ? d.source.id : parent?.teamMarkerUid ?? '',
      anchorMode: parent ? 'branch' : d.source.type === 'operator' ? 'operator' : d.source.type === 'vehicle' ? 'vehicle' : d.source.type === 'building' ? 'building' : d.source.type === 'team' ? 'team' : 'free',
      anchorOperatorUid: d.source.type === 'operator' ? d.source.id : undefined,
      anchorVehicleUid: d.source.type === 'vehicle' ? d.source.id : undefined,
      anchorBuildingUid: d.source.type === 'building' ? d.source.id : undefined,
      name: parent ? `${parent.name} · 分支` : `${d.source.title}行动`, orderType: parent?.orderType ?? 'move', status: 'planned',
      color: parent?.color ?? teamOf(unit?.team ?? 'A').color, lineStyle: parent?.lineStyle ?? 'solid', geometryType: parent?.geometryType ?? 'straight', opacity: .92, strokeWidth: 3.5,
      waypoints: d.points, operatorIds: d.source.type === 'operator' ? [d.source.id] : [], vehicleIds: d.source.type === 'vehicle' ? [d.source.id] : [],
      branchFromRouteUid: parent?.uid, branchFromWaypointIndex: parent ? d.source.index ?? parent.waypoints.length - 1 : undefined, createdAt: Date.now(),
    }
    p.onCreateRoute(route)
    const hit: TacticalHit = { type: 'route', id: route.uid, title: route.name, latlng: d.points[0] }
    this.selected.clear(); this.selected.set(this.key(hit), hit); this.reportSelection()
  }

  dispose(): void {
    if (this.imageRefresh) clearTimeout(this.imageRefresh)
    this.disposed = true
    window.removeEventListener('keydown', this.onKeyDown)
    this.clearGroup(this.group); this.clearGroup(this.preview)
    this.group.removeFromParent(); this.preview.removeFromParent()
    for (const texture of this.textureCache.values()) texture.dispose()
    this.textureCache.clear(); this.imageCache.clear()
  }

  private get stages() { return this.props?.modeData?.stages ?? this.props?.stages ?? [] }
  private get stageIndex(): number { return this.props?.modeData ? Math.max(0, this.stages.findIndex((s) => s.id === this.props?.modeStageId)) : this.props?.capturedStageIndex ?? 0 }
  private key(hit: TacticalHit): string { return `${hit.type}:${hit.stageId ?? ''}:${hit.id}:${hit.index ?? ''}` }
  private ownColor(side: string | undefined): string { return side === this.props?.view ? '#01ff84' : '#e0453a' }
  private unit(hit: TacticalHit): UnitData | undefined {
    const p = this.props
    if (!p) return undefined
    if (hit.type === 'operator') return p.operators.find((entry) => entry.uid === hit.id)
    if (hit.type === 'vehicle') return p.state.vehicles[p.view].find((entry) => entry.uid === hit.id)
    if (hit.type === 'building') return p.buildings.find((entry) => entry.uid === hit.id)
    if (hit.type === 'team') return p.teams.find((entry) => entry.uid === hit.id)
    if (hit.type === 'support') return p.fieldSupports.find((entry) => entry.uid === hit.id)
    return undefined
  }
  private isLocked(hit: TacticalHit): boolean {
    if (!this.props || (hit.type !== 'drawing' && hit.type !== 'drawing-vertex')) return false
    return parseFeatures(this.props.state.drawings[this.props.view]).features.some((feature, index) => featureId(feature, index) === hit.id && feature.properties?.locked === true)
  }

  private clearGroup(group: THREE.Group): void {
    const removed = new Set<THREE.Object3D>()
    group.traverse((object) => {
      removed.add(object)
      if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Sprite) {
        if ('geometry' in object) object.geometry.dispose()
        const materials = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) material.dispose()
      }
    })
    this.pickables = this.pickables.filter((object) => !removed.has(object))
    for (let i = this.sprites.length - 1; i >= 0; i--) if (removed.has(this.sprites[i])) this.sprites.splice(i, 1)
    for (let i = this.lines.length - 1; i >= 0; i--) if (removed.has(this.lines[i])) this.lines.splice(i, 1)
    group.clear()
  }
  private clearPreview(): void { this.clearGroup(this.preview); this.options.invalidate() }
  private drawPreview(points: LatLng[], color: string): void { this.clearPreview(); this.path(this.preview, points, color, 3, 'dashed'); this.options.invalidate() }

  private rebuild(): void {
    if (this.disposed || !this.props) return
    const p = this.props
    this.clearGroup(this.group); this.pickables = []; this.sprites.length = 0; this.lines.length = 0
    if (p.layers.zones) {
      const stage = this.stages[this.stageIndex]
      if (stage) {
        this.area(this.group, stage.attackBaseZone, this.ownColor('attack'), .075)
        this.area(this.group, stage.defenseBaseZone, this.ownColor('defense'), .075)
      }
    }
    for (let si = 0; si < this.stages.length; si++) {
      if (si !== this.stageIndex) continue
      const stage = this.stages[si]
      const owner = si < this.stageIndex ? 'attack' : si === this.stageIndex ? 'neutral' : 'defense'
      if (p.layers.points && p.layers.pointsFrontline && stage.zone) this.path(this.group, stage.zone.latlngs, owner === 'neutral' ? '#f4cf67' : this.ownColor(owner), 2, 'dashed', true)
      for (const objective of stage.points) {
        const state = readStageObjectiveValue(p.battleContext.objectiveStates, stage.id, objective.name, this.stages[this.stageIndex]?.id)
        const color = (state?.owner ?? owner) === 'neutral' ? '#f4cf67' : this.ownColor(state?.owner ?? owner)
        const hit: TacticalHit = { type: 'point', id: objective.name, stageId: stage.id, title: `${stage.id} ${objective.name} · ${objective.note}`, latlng: [objective.lat, objective.lng] }
        if (p.layers.points && p.layers.pointsCapture) this.area(this.group, objective.capturable, color, .12, hit)
        if (p.layers.points && p.layers.pointsLabels) this.marker(this.group, hit.latlng, p.layers.pointAnnotations ? objective.name : '', color, hit, 1, `${POINT_ICON_BASE}/${objective.icon}.png`, 44)
      }
      if (p.layers.spawns && si === this.stageIndex) {
        const spawnEntries = stage.spawns?.length ? stage.spawns : [...stage.attackSpawns.map((pos, i) => ({ uid: `${stage.id}-attack-${i}`, stageId: stage.id, name: stage.attackSpawnNames?.[i] ?? '攻方基地', side: 'attack' as const, lat: pos[0], lng: pos[1] })), ...stage.defenseSpawns.map((pos, i) => ({ uid: `${stage.id}-defense-${i}`, stageId: stage.id, name: stage.defenseSpawnNames?.[i] ?? '守方基地', side: 'defense' as const, lat: pos[0], lng: pos[1] }))]
        for (const spawn of spawnEntries) {
          const hit: TacticalHit = { type: 'spawn', id: spawn.uid, title: spawn.name, stageId: stage.id, latlng: [spawn.lat, spawn.lng] }
          const icon = `${spawn.side === 'attack' ? 'g' : 'f'}_jdbsd_${spawn.side === p.view ? 'g' : 'r'}`
          this.marker(this.group, hit.latlng, p.layers.spawnAnnotations ? spawn.name : '', this.ownColor(spawn.side), hit, 1, `${POINT_ICON_BASE}/${icon}.png`, 38)
        }
      }
    }
    if (p.layers.props) for (const [i, prop] of (p.modeData?.props ?? p.propsOverride ?? MAP_PROPS[p.config.id] ?? []).entries()) {
      if (p.propVis[prop.name] === false) continue
      const hit: TacticalHit = { type: 'prop', id: `prop-${i}`, title: prop.name, latlng: [prop.lat, prop.lng] }
      const colors: Record<string, string> = { 载具补给站: '#2f6fed', 固定防空炮: '#e0453a', 密集阵: '#32b8c6', 火神炮: '#e0453a', 固定机枪: '#f08c2a', 岸防炮: '#d63f3f', 滑索: '#2ec4b6', 电梯: '#8b98ab', 固定弹药箱: '#f4cf67' }
      this.marker(this.group, hit.latlng, '', colors[prop.name] ?? '#8b98ab', hit, 1, `${POINT_ICON_BASE}/${prop.icon}.png`, 28)
    }
    if (p.layers.vehicleRefresh && p.modeData) for (const point of p.modeData.vehicleRefreshPoints) {
      const rules = p.modeData.vehicleRefreshRules.filter((rule) => rule.refreshPointUid === point.uid && isVehicleRefreshRuleInStage(rule, { stages: this.stages, currentStageIndex: this.stageIndex }))
      if (!rules.length) continue
      const eligible = rules.some((rule) => !p.usedVehicleRefreshRuleIds.includes(rule.uid) && evaluateVehicleRefreshRule(rule, p.battleContext, { stages: this.stages, currentStageIndex: this.stageIndex }).eligible)
      const hit: TacticalHit = { type: 'refresh', id: point.uid, title: point.name, latlng: [point.lat, point.lng] }
      this.marker(this.group, hit.latlng, '', eligible ? '#01ff84' : '#7a8185', hit, 1, rules.find(rule => rule.action === 'refresh')?.vehicle.iconUrl, 38)
    }
    for (const vehicle of p.state.vehicles[p.view] ?? []) this.renderUnit('vehicle', vehicle, vehicle.name, vehicle.iconUrl)
    if (p.wargame.enabled) {
      for (const building of p.buildings) this.renderUnit('building', building, building.name, buildingUnitOf(building.kind).iconUrl)
      for (const operator of p.operators) if (operator.lat != null && operator.lng != null) {
        const profile = profileOf(operator.operatorId)
        this.renderUnit('operator', operator, `${operator.name} ${profile.name}${operator.status === 'killed' ? ' ×' : operator.status === 'injured' ? ' +' : ''}`, operatorClassOf(operator.cls).iconUrl)
      }
      for (const team of p.teams) if (team.lat != null && team.lng != null) this.renderUnit('team', team, `${team.team} ${team.name || '小队'}`)
      for (const route of p.routes) this.renderRoute(route)
      if (p.wargame.showConnections) for (const connection of p.connections) {
        const a = p.operators.find((op) => op.uid === connection.operatorAId), b = p.operators.find((op) => op.uid === connection.operatorBId)
        if (a?.lat == null || a.lng == null || b?.lat == null || b.lng == null) continue
        const hit: TacticalHit = { type: 'connection', id: connection.id, title: `${a.name} ↔ ${b.name}`, latlng: [(a.lat + b.lat) / 2, (a.lng + b.lng) / 2] }
        this.path(this.group, [[a.lat, a.lng], [b.lat, b.lng]], teamOf(connection.team).color, 2, 'dotted', false, hit)
      }
      for (const support of p.fieldSupports) {
        const hit: TacticalHit = { type: 'support', id: support.uid, title: support.name, latlng: [support.lat, support.lng] }
        const ring = circle(hit.latlng, support.radius)
        this.area(this.group, ring, this.ownColor(support.side), .12, hit); this.path(this.group, ring, this.ownColor(support.side), 2)
        this.marker(this.group, hit.latlng, support.name, this.ownColor(support.side), hit, .9, support.iconUrl)
      }
      for (const action of p.state.skillActions ?? []) {
        if (!action.visible || !action.geometry) continue
        const geometry = action.geometry, color = this.ownColor(action.side)
        let points: LatLng[] = []
        if (geometry.type === 'point') points = [geometry.position]
        else if (geometry.type === 'area') points = circle(geometry.center, geometry.radius)
        else if (geometry.type === 'line' || geometry.type === 'trajectory') points = geometry.points
        else if (geometry.type === 'curve') points = this.quadratic(geometry.start, geometry.control ?? geometry.controls?.[0] ?? centerOf([geometry.start, geometry.end]), geometry.end)
        if (!points.length) continue
        const hit: TacticalHit = { type: 'skill', id: action.uid, title: action.skillName, latlng: geometry.type === 'area' ? geometry.center : points[points.length - 1] }
        if (geometry.type === 'area') this.area(this.group, points, color, .15, hit)
        else if (points.length > 1) this.path(this.group, points, color, 3, 'dashed', false, hit)
        this.marker(this.group, hit.latlng, action.skillName, color, hit, .85, action.iconUrl)
      }
    }
    const visibleFeatures = this.gesture?.eraserFeatures ?? parseFeatures(p.state.drawings[p.view]).features
    for (const [index, feature] of visibleFeatures.entries()) this.renderFeature(feature, index)
    if (this.camera) this.updateScale(this.camera, this.viewportHeight)
    this.options.invalidate()
  }

  private renderUnit(type: TacticalHitType, unit: UnitData, title: string, icon?: string): void {
    if (unit.lat == null || unit.lng == null) return
    const hit: TacticalHit = { type, id: unit.uid, title, latlng: [unit.lat, unit.lng] }
    const color = this.ownColor(unit.side), selected = this.selected.has(this.key(hit)) || this.props?.pendingConnect === unit.uid
    this.marker(this.group, hit.latlng, title, selected ? '#f4cf67' : color, hit, 1, icon, 32)
    const angle = (unit.rotation ?? 0) * Math.PI / 180
    const tip: LatLng = [unit.lat + Math.cos(angle) * 2, unit.lng + Math.sin(angle) * 2]
    this.path(this.group, [hit.latlng, tip], color, 3)
    if (this.props?.wargame.showFireLines && unit.fireLineEnabled) {
      const end: LatLng = [unit.lat + Math.cos(angle) * (unit.fireLineLength ?? 56), unit.lng + Math.sin(angle) * (unit.fireLineLength ?? 56)]
      this.path(this.group, [hit.latlng, end], unit.team ? teamOf(unit.team).color : color, 1.4, 'dashed')
    }
  }

  private renderRoute(route: TacticalRoute): void {
    let points = route.waypoints
    if (route.geometryType === 'curve' && points.length > 2) {
      const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], 0)))
      points = curve.getPoints(Math.min(400, points.length * 24)).map((p) => [p.x, p.y])
    }
    const hit: TacticalHit = { type: 'route', id: route.uid, title: route.name, latlng: centerOf(points) }
    const selected = this.selected.has(this.key(hit)), color = selected ? '#ffe58a' : route.color
    this.path(this.group, points, color, (route.strokeWidth ?? 3.5) + (selected ? 1.5 : 0), route.lineStyle, false, hit)
    this.arrow(this.group, points, color)
    if (this.props?.wargame.showRouteLabels && route.showLabel !== false && points.length) {
      const label = route.labelPosition ?? points[Math.floor(points.length / 2)]
      this.marker(this.group, label, `${ORDER_NAMES[ORDERS.indexOf(route.orderType)] ?? '行动'} · ${route.name}`, color, hit, .82)
    }
    if (selected) for (const [index, point] of route.waypoints.entries()) this.marker(this.group, point, `${index + 1}`, '#ffe58a', { ...hit, type: 'route-vertex', index, latlng: point }, .7, undefined, 23)
  }

  private renderFeature(feature: Feature, index: number, group = this.group): void {
    const props = feature.properties ?? {}, id = featureId(feature, index), points = positionsOf(feature)
    if (!points.length) return
    const hit: TacticalHit = { type: 'drawing', id, title: String(props.type === 'text' ? props.text || '文字标注' : ({ pen: '画笔', line: '线条', arrow: '箭头', defense: '防线', rect: '矩形', circle: '圆形' } as Record<string, string>)[String(props.type)] ?? '绘制图形'), latlng: centerOf(points) }
    const selected = this.selected.has(this.key(hit)), color = selected ? '#ffe58a' : String(props.color ?? this.props?.draw.color ?? '#84d4f6')
    const weight = Number(props.weight ?? 3) + (selected ? 1.2 : 0), dash = String(props.dash ?? 'solid')
    const interactiveHit = group === this.group ? hit : undefined
    if (feature.geometry.type === 'Point') {
      if (props.type === 'text') this.marker(group, points[0], String(props.text || '文字标注'), color, interactiveHit, Math.min(2.2, Math.max(.65, Number(props.fontSize ?? 16) / 16)))
      else if (props.type === 'circle') {
        const ring = circle(points[0], Number(props.radius ?? 1), Number(props.radiusY ?? props.radius ?? 1))
        if (props.fillEnabled) this.area(group, ring, String(props.fillColor ?? color), .2, interactiveHit)
        this.path(group, ring, color, weight, dash, true, interactiveHit)
      } else this.marker(group, points[0], hit.title, color, interactiveHit, .8)
    } else if (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon') {
      const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
      for (const polygon of polygons) {
        const ring = polygon[0].map(asLatLng)
        if (props.fillEnabled || props.type === 'defense') this.area(group, ring, String(props.type === 'defense' ? color : props.fillColor ?? color), .28, interactiveHit)
        if (props.type !== 'defense') this.path(group, ring, color, weight, dash, true, interactiveHit)
      }
    } else {
      this.path(group, points, color, weight, dash, false, interactiveHit)
      if (props.type === 'arrow') this.arrow(group, points, color, String(props.arrowStyle ?? 'triangle'), Number(props.arrowSize ?? 12))
    }
    if (selected && group === this.group && props.type !== 'defense') {
      const vertices = feature.geometry.type === 'Point' ? [] : points
      if (vertices.length <= 80) for (const [vi, point] of vertices.entries()) this.marker(group, point, `${vi + 1}`, '#ffe58a', { ...hit, type: 'drawing-vertex', index: vi, latlng: point }, .6, undefined, 19)
    }
  }

  private marker(group: THREE.Group, point: LatLng, label: string, color: string, hit?: TacticalHit, scale = 1, icon?: string, height = 29): void {
    const text = label.length > 32 ? label.slice(0, 31) + '…' : label
    const type = hit?.type
    const unit = hit ? this.unit(hit) : undefined
    const pawn = type === 'operator' || type === 'team' || type === 'vehicle' || type === 'building'
    const dedicated = Boolean(icon) || pawn
    const team = unit?.team ? teamOf(unit.team) : undefined
    const width = dedicated ? Math.max(height + 4, Math.min(190, text.length * 12 + 12)) : Math.min(330, Math.max(height, text.length * 13 + 19))
    const fullHeight = dedicated ? height + (text ? 19 : 0) + 4 : height
    const cacheKey = `${type ?? 'label'}|${text}|${color}|${icon ?? ''}|${height}|${team?.id ?? ''}`
    let texture = this.textureCache.get(cacheKey)
    if (!texture) {
      const canvas = document.createElement('canvas'); canvas.width = Math.round(width * 2); canvas.height = fullHeight * 2
      const ctx = canvas.getContext('2d')!
      ctx.scale(2, 2); ctx.strokeStyle = color; ctx.lineWidth = 1.6
      if (dedicated) {
        const centerX = width / 2, centerY = height / 2 + 2
        ctx.fillStyle = pawn && team ? team.color : '#0e1112'
        ctx.globalAlpha = pawn ? .85 : .8
        ctx.beginPath()
        if (type === 'point') ctx.rect(centerX - height / 2 + 5, 6, height - 10, height - 10)
        else ctx.arc(centerX, centerY, height / 2 - 1, 0, Math.PI * 2)
        ctx.fill(); ctx.globalAlpha = 1; ctx.stroke()
        if (type === 'team') {
          ctx.font = '800 21px "Microsoft YaHei", sans-serif'; ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(team?.id ?? '', centerX, centerY)
        }
      } else {
        ctx.fillStyle = 'rgba(14,17,18,.92)'
        ctx.fillRect(0, 0, width, fullHeight); ctx.strokeRect(.5, .5, width - 1, fullHeight - 1)
      }
      if (icon) {
        const image = this.imageCache.get(icon)
        if (image?.complete && image.naturalWidth) {
          const available = type === 'point' || type === 'spawn' ? height : height - 8
          const ratio = Math.min(available / image.naturalWidth, available / (image.naturalHeight || image.naturalWidth))
          const iw = image.naturalWidth * ratio, ih = (image.naturalHeight || image.naturalWidth) * ratio
          ctx.drawImage(image, (width - iw) / 2, (height - ih) / 2 + 2, iw, ih)
        }
        else if (!image) {
          const next = new Image(); this.imageCache.set(icon, next)
          next.onload = () => {
            if (this.disposed) return
            for (const [key, value] of this.textureCache) if (value.userData.iconUrl === icon) { value.dispose(); this.textureCache.delete(key) }
            if (!this.imageRefresh) this.imageRefresh = setTimeout(() => { this.imageRefresh = null; if (!this.disposed) this.rebuild() }, 16)
          }
          next.src = icon
        }
      }
      if (pawn && team && type !== 'team') {
        ctx.fillStyle = '#0e1112'; ctx.fillRect(width / 2 + height / 2 - 9, height - 10, 14, 14)
        ctx.font = '700 10px "Microsoft YaHei", sans-serif'; ctx.fillStyle = '#eaebeb'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(team.id, width / 2 + height / 2 - 2, height - 3)
      }
      if (text) {
        if (dedicated) { ctx.fillStyle = 'rgba(14,17,18,.86)'; ctx.fillRect(0, height + 3, width, 17) }
        ctx.font = `600 ${dedicated ? 12 : Math.min(15, height - 8)}px "Microsoft YaHei", sans-serif`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillStyle = dedicated ? '#eaebeb' : color; ctx.fillText(text, width / 2, dedicated ? height + 11 : height / 2, width - 8)
      }
      texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.generateMipmaps = false; texture.minFilter = THREE.LinearFilter
      texture.userData.iconUrl = icon
      this.textureCache.set(cacheKey, texture)
    }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }))
    sprite.position.copy(this.options.toWorld(point[0], point[1], 3.5)); sprite.center.set(.5, 0)
    sprite.userData.width = width * scale; sprite.userData.height = fullHeight * scale; sprite.userData.iconUrl = icon; sprite.userData.color = color; sprite.renderOrder = 120
    sprite.scale.set(width * .18 * scale, fullHeight * .18 * scale, 1)
    if (hit) { sprite.userData.hit = hit; sprite.userData.pickPriority = hit.type.includes('vertex') ? 12 : 8; this.pickables.push(sprite) }
    group.add(sprite); this.sprites.push(sprite)
  }

  private path(group: THREE.Group, raw: LatLng[], color: string, width = 2, dash = 'solid', closed = false, hit?: TacticalHit): void {
    if (raw.length < 2) return
    const points = [...raw]
    if (closed && distance(points[0], points[points.length - 1]) > .001) points.push(points[0])
    const positions: number[] = []
    // Sample the surface along each segment, rather than connecting endpoints
    // through hills. No gameplay line-of-sight claim is made by these overlays.
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1], steps = Math.min(80, Math.max(1, Math.ceil(distance(a, b) / 1.2)))
      for (let j = 0; j < steps; j++) {
        const t = j / steps, v = this.options.toWorld(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 1.4)
        positions.push(v.x, v.y, v.z)
      }
    }
    const last = this.options.toWorld(points[points.length - 1][0], points[points.length - 1][1], 1.4); positions.push(last.x, last.y, last.z)
    const geometry = new LineGeometry(); geometry.setPositions(positions)
    const material = new LineMaterial({ color, linewidth: Math.max(1, width), transparent: true, opacity: .93, depthTest: false, depthWrite: false, dashed: dash !== 'solid', dashSize: dash === 'dotted' ? 1.2 : 6, gapSize: dash === 'dotted' ? 5 : 4, toneMapped: false })
    material.resolution.set(1400, this.viewportHeight)
    const line = new Line2(geometry, material); line.computeLineDistances(); line.renderOrder = 100
    if (hit) { line.userData.hit = hit; line.userData.pickPriority = 2; this.pickables.push(line) }
    group.add(line); this.lines.push(line)
  }

  private area(group: THREE.Group, raw: LatLng[], color: string, opacity: number, hit?: TacticalHit): void {
    const ring = raw.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    if (ring.length < 3) return
    if (distance(ring[0], ring[ring.length - 1]) < .0001) ring.pop()
    const triangles = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[1], p[0])), [])
    const vertices = ring.flatMap((p) => this.options.toWorld(p[0], p[1], 1.1).toArray())
    const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); geometry.setIndex(triangles.flat())
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }))
    mesh.renderOrder = 80
    if (hit) { mesh.userData.hit = hit; mesh.userData.pickPriority = 0; this.pickables.push(mesh) }
    group.add(mesh)
  }

  private arrow(group: THREE.Group, points: LatLng[], color: string, style = 'triangle', pixels = 12): void {
    if (points.length < 2) return
    const end = points[points.length - 1], start = points[points.length - 2], angle = Math.atan2(end[1] - start[1], end[0] - start[0]), size = Math.min(6, Math.max(.25, this.pixelRadius(end, pixels)))
    const a: LatLng = [end[0] - Math.cos(angle - .5) * size, end[1] - Math.sin(angle - .5) * size], b: LatLng = [end[0] - Math.cos(angle + .5) * size, end[1] - Math.sin(angle + .5) * size]
    if (style === 'outline') this.path(group, [end, a, b, end], color, 2)
    else if (style === 'chevron' || style === 'classic') this.path(group, [a, end, b], color, style === 'chevron' ? 3.5 : 2.5)
    else if (style === 'diamond') {
      const tail: LatLng = [end[0] - Math.cos(angle) * size * 1.6, end[1] - Math.sin(angle) * size * 1.6]
      this.area(group, [end, a, tail, b], color, .95)
    } else this.area(group, [end, a, b], color, .95)
  }

  private shapeFeatures(tool: ToolMode, raw: LatLng[], preview = false): Feature[] {
    const p = this.props
    if (!p || raw.length < 2) return []
    const id = preview ? 'preview' : uid('draw'), a = raw[0], b = raw[raw.length - 1]
    const props = { ...p.draw, type: tool, uid: id, group: id, curve: p.draw.curve }
    let points = raw
    if (['line', 'arrow', 'defense'].includes(tool) && p.draw.curve !== 'freehand') {
      points = [a, b]
      if (p.draw.curve === 'smooth') {
        const amount = p.draw.curveAmount / 100 * .8
        points = this.quadratic(a, [(a[0] + b[0]) / 2 + (b[1] - a[1]) * amount, (a[1] + b[1]) / 2 - (b[0] - a[0]) * amount], b)
      }
    }
    if (tool === 'rect') return [{ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[asPosition(a), [b[1], a[0]], asPosition(b), [a[1], b[0]], asPosition(a)]] } }]
    if (tool === 'circle') {
      const center: LatLng = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], radius = Math.max(.1, Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / 2)
      return [{ type: 'Feature', properties: { ...props, radius, radiusY: radius }, geometry: { type: 'Point', coordinates: asPosition(center) } }]
    }
    if (tool === 'defense') {
      const features: Feature[] = [], step = Math.max(.45, p.draw.weight * .19), half = step * .4
      for (let i = 1; i < points.length; i++) {
        const from = points[i - 1], to = points[i], length = distance(from, to), count = Math.min(300, Math.ceil(length / step)), angle = Math.atan2(to[1] - from[1], to[0] - from[0])
        for (let j = 0; j < count; j++) {
          const t = (j + .5) / count, center: LatLng = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]
          const tri: LatLng[] = [[center[0] - Math.cos(angle) * half, center[1] - Math.sin(angle) * half], [center[0] + Math.cos(angle) * half, center[1] + Math.sin(angle) * half], [center[0] - Math.sin(angle) * step * .85, center[1] + Math.cos(angle) * step * .85]]
          features.push({ type: 'Feature', properties: { ...props, defensePath: points.map(asPosition) }, geometry: { type: 'Polygon', coordinates: [[...tri, tri[0]].map(asPosition)] } })
        }
      }
      return features
    }
    return [{ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: points.map(asPosition) } }]
  }

  private quadratic(a: LatLng, c: LatLng, b: LatLng): LatLng[] { return Array.from({ length: 41 }, (_, i) => { const t = i / 40, s = 1 - t; return [s * s * a[0] + 2 * s * t * c[0] + t * t * b[0], s * s * a[1] + 2 * s * t * c[1] + t * t * b[1]] }) }
  private pixelRadius(point: LatLng, pixels: number): number {
    const camera = this.camera, world = this.options.toWorld(point[0], point[1], 0)
    let worldPerPixel = .8
    if (camera instanceof THREE.PerspectiveCamera) {
      const direction = new THREE.Vector3(); camera.getWorldDirection(direction)
      const depth = Math.max(camera.near * 2, world.clone().sub(camera.position).dot(direction))
      worldPerPixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth / this.viewportHeight
    } else if (camera instanceof THREE.OrthographicCamera) worldPerPixel = (camera.top - camera.bottom) / camera.zoom / this.viewportHeight
    const offset = this.options.toWorld(point[0], point[1] + 1, 0), metersPerMapUnit = Math.hypot(offset.x - world.x, offset.z - world.z) || 4.6875
    return Math.max(.025, pixels * worldPerPixel / metersPerMapUnit)
  }

  /** Cut linework in map coordinates, preserving the native GeoJSON schema.
   * One complete eraser gesture commits one before/after history entry. */
  private eraseAt(point: LatLng, directId?: string, render = true): void {
    const g = this.gesture, p = this.props
    if (!g?.eraserFeatures || !p) return
    const radius = this.pixelRadius(point, p.draw.eraserSize / 2)
    if (p.draw.eraserMode === 'shape') {
      const remove = new Set<string>(directId ? [directId] : [])
      g.eraserFeatures.forEach((feature, index) => {
        if (feature.properties?.locked === true) { remove.delete(featureId(feature, index)); return }
        const vertices = positionsOf(feature)
        let hit = vertices.length === 1 && distance(vertices[0], point) <= radius
        for (let i = 1; !hit && i < vertices.length; i++) hit = pointSegmentDistance(point, vertices[i - 1], vertices[i]) <= radius
        if (!hit && feature.geometry.type === 'Polygon') hit = inPolygon(point, vertices)
        if (hit) remove.add(featureId(feature, index))
      })
      g.eraserFeatures = g.eraserFeatures.filter((feature, index) => feature.properties?.locked === true || !remove.has(featureId(feature, index)))
    } else {
      const next: Feature[] = []
      for (const feature of g.eraserFeatures) {
        const properties = feature.properties ?? {}
        if (properties.locked === true) { next.push(feature); continue }
        let points = positionsOf(feature)
        if (feature.geometry.type === 'Point') {
          if (properties.type === 'circle') points = circle(points[0], Number(properties.radius ?? 1), Number(properties.radiusY ?? properties.radius ?? 1))
          else { if (!points.length || distance(points[0], point) > radius) next.push(feature); continue }
        }
        if (points.length < 2) { next.push(feature); continue }
        let intersects = false
        for (let i = 1; i < points.length && !intersects; i++) intersects = pointSegmentDistance(point, points[i - 1], points[i]) < radius
        if (!intersects) { next.push(feature); continue }
        // Filled defense triangles are individual repeating pieces; local
        // erasing removes touched pieces, without deleting the rest of a group.
        if (properties.type === 'defense') continue
        const fragments: LatLng[][] = [], current: LatLng[] = []
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i], samples = Math.max(1, Math.min(500, Math.ceil(distance(a, b) / Math.max(.03, radius * .22))))
          for (let j = i === 1 ? 0 : 1; j <= samples; j++) {
            const t = j / samples, sample: LatLng = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
            if (distance(sample, point) < radius) { if (current.length > 1) fragments.push([...current]); current.length = 0 }
            else current.push(sample)
          }
        }
        if (current.length > 1) fragments.push(current)
        for (const fragment of fragments) next.push({ type: 'Feature', properties: { ...properties, uid: uid('fragment'), type: properties.type === 'arrow' ? 'line' : 'pen', curve: 'freehand', fillEnabled: false }, geometry: { type: 'LineString', coordinates: fragment.map(asPosition) } })
      }
      g.eraserFeatures = next
    }
    if (render) { this.rebuild(); this.clearPreview(); this.path(this.preview, circle(point, radius), '#ffe58a', 1.5); this.options.invalidate() }
  }

  private commitFeatures(features: Feature[], before?: string): void {
    const p = this.props
    if (!p) return
    const old = before ?? p.state.drawings[p.view] ?? EMPTY, after = JSON.stringify({ type: 'FeatureCollection', features })
    if (old !== after) p.onCommitDraw(old, after)
  }
  private removeDrawings(ids: string[]): void { const p = this.props; if (!p) return; const set = new Set(ids); this.commitFeatures(parseFeatures(p.state.drawings[p.view]).features.filter((f, i) => f.properties?.locked === true || !set.has(featureId(f, i)))) }

  private moveSelection(delta: LatLng): void {
    const p = this.props
    if (!p) return
    const positions: TacticalSelectionMove['positions'] = {}
    const drawings = new Set<string>()
    for (const hit of this.selected.values()) {
      if (this.isLocked(hit)) continue
      const point: LatLng = [hit.latlng[0] + delta[0], hit.latlng[1] + delta[1]]
      if (hit.type === 'operator' || hit.type === 'vehicle' || hit.type === 'team' || hit.type === 'building') {
        positions[hit.type] = { ...positions[hit.type], [hit.id]: point }
      }
      else if (hit.type === 'support') p.onMoveFieldSupport(hit.id, point[0], point[1])
      else if (hit.type === 'drawing') drawings.add(hit.id)
      else if (hit.type === 'route-vertex') {
        const route = p.routes.find((r) => r.uid === hit.id)
        if (route && hit.index != null) this.moveRouteVertex(route, hit.index, point)
      } else if (hit.type === 'drawing-vertex' && hit.index != null) this.moveFeatureVertex(hit.id, hit.index, point)
      hit.latlng = point
    }
    const before = p.state.drawings[p.view] ?? EMPTY
    const after = drawings.size ? JSON.stringify({
      type: 'FeatureCollection',
      features: parseFeatures(before).features.map((f, i) => drawings.has(featureId(f, i))
        ? mapFeature(f, (q) => [q[0] + delta[0], q[1] + delta[1]]) : f),
    }) : before
    if (before !== after || Object.keys(positions).length) {
      p.onCommitSelectionMove({ positions, drawing: before === after ? undefined : { before, after } })
    }
  }

  private moveFeatureVertex(id: string, vertex: number, point: LatLng): void {
    const p = this.props
    if (!p) return
    const features = parseFeatures(p.state.drawings[p.view]).features.map((f, i) => {
      if (featureId(f, i) !== id) return f
      let index = 0
      const vertices = positionsOf(f), first = vertices[0], last = vertices[vertices.length - 1]
      const closedEndpoint = vertices.length > 2 && distance(first, last) < 1e-7 && (vertex === 0 || vertex === vertices.length - 1)
      return mapFeature(f, (q) => {
        const current = index++
        if (current === vertex || (closedEndpoint && distance(q, first) < 1e-7)) return point
        return q
      })
    })
    this.commitFeatures(features)
  }

  private moveRouteVertex(route: TacticalRoute, index: number, point: LatLng, visited = new Set<string>()): void {
    const p = this.props
    if (!p || visited.has(route.uid)) return
    visited.add(route.uid)
    if (index === 0) {
      if (route.anchorMode === 'operator' && route.anchorOperatorUid) { p.onMoveOperator(route.anchorOperatorUid, point[0], point[1]); return }
      if (route.anchorMode === 'vehicle' && route.anchorVehicleUid) { p.onMoveVehicle(route.anchorVehicleUid, point[0], point[1]); return }
      if (route.anchorMode === 'building' && route.anchorBuildingUid) { p.onMoveBuilding(route.anchorBuildingUid, point[0], point[1]); return }
      if (route.anchorMode === 'team' && route.teamMarkerUid) { p.onMoveTeamMarker(route.teamMarkerUid, point[0], point[1]); return }
      if (route.anchorMode === 'branch' && route.branchFromRouteUid) {
        const parent = p.routes.find((r) => r.uid === route.branchFromRouteUid)
        if (parent) { this.moveRouteVertex(parent, route.branchFromWaypointIndex ?? parent.waypoints.length - 1, point, visited); return }
      }
    }
    const waypoints = [...route.waypoints]; waypoints[index] = point; p.onUpdateRoute(route.uid, { waypoints })
  }

  private selectPolygon(points: LatLng[]): void {
    const p = this.props
    if (!p || points.length < 3) return
    this.selected.clear()
    for (const object of this.pickables) {
      const hit = object.userData.hit as TacticalHit | undefined
      if (hit && ['drawing', 'operator', 'team', 'vehicle', 'building', 'support'].includes(hit.type) && inPolygon(hit.latlng, points)) this.selected.set(this.key(hit), hit)
    }
    p.onDeleteSelCount([...this.selected.values()].filter((h) => h.type === 'drawing').length)
    this.reportSelection(); this.rebuild()
  }

  private addText(point: LatLng): void {
    const p = this.props
    if (!p) return
    const text = window.prompt('输入地图标注文字', '')
    if (text == null || !text.trim()) return
    const feature: Feature = { type: 'Feature', properties: { uid: uid('text'), type: 'text', text: text.trim(), color: p.draw.color, fontSize: 16, backgroundColor: 'transparent', borderWidth: 0, fontWeight: 'normal', textAlign: 'center', width: 160, rotation: 0 }, geometry: { type: 'Point', coordinates: asPosition(point) } }
    this.commitFeatures([...parseFeatures(p.state.drawings[p.view]).features, feature])
  }

  private measure(point: LatLng): void {
    if (!this.measureStart) {
      this.measureStart = point
      this.options.onSelection({ type: 'prop', id: 'measure', title: '测量距离', latlng: point, detail: '点击第二个位置，测量地形上两点的水平距离和高差。', actions: [{ label: '取消测量', run: () => this.cancel() }] })
      return
    }
    const a = this.measureStart, worldA = this.options.toWorld(a[0], a[1], 0), worldB = this.options.toWorld(point[0], point[1], 0)
    const horizontal = distance(a, point) * (this.props?.config.metersPerMapUnit ?? 4.6875)
    const vertical = this.options.heightAt ? this.options.heightAt(point[0], point[1]) - this.options.heightAt(a[0], a[1]) : worldB.y - worldA.y
    this.drawPreview([a, point], '#ffe58a'); this.measureStart = null
    this.options.onSelection({ type: 'prop', id: 'measure', title: `水平距离 ${horizontal.toFixed(1)} 米`, latlng: point, detail: `高差 ${vertical >= 0 ? '+' : ''}${vertical.toFixed(1)} 米；直线空间距离 ${Math.hypot(horizontal, vertical).toFixed(1)} 米。`, actions: [{ label: '继续测量', run: () => { this.clearPreview(); this.options.onSelection(null) } }, { label: '结束测量', run: () => { this.cancel(); this.props?.onTool('pan') } }] })
  }

  private startRoute(hit: TacticalHit, parent?: TacticalRoute): void {
    this.props?.onTool('pan')
    this.draft = { source: hit, points: [hit.latlng], parent }
    this.reportDraft()
  }
  private reportDraft(): void {
    const d = this.draft
    if (!d) return
    this.options.onSelection({ ...d.source, title: `${d.parent ? '路线分支' : '规划路线'} · ${d.source.title}`, detail: `点击地形添加途经点，右键或“完成路线”结束。已添加 ${Math.max(0, d.points.length - 1)} 个途经点。`, actions: [{ label: '完成路线', run: () => this.finishRoute() }, { label: '撤回节点', run: () => { if (d.points.length > 1) d.points.pop(); this.reportDraft(); this.drawPreview(d.points, '#f8d879') } }, { label: '取消', run: () => this.cancel() }] })
  }

  private reportSelection(): void {
    const p = this.props, hits = [...this.selected.values()]
    if (!p || !hits.length) { this.options.onSelection(null); return }
    if (this.draft) { this.reportDraft(); return }
    const hit = hits[0], actions: TacticalSelection['actions'] = []
    const action = (label: string, run: () => void) => actions.push({ label, run })
    let detail = '拖动可移动位置。'
    if (hits.length > 1) {
      detail = '拖动选中的兵棋或图形可整体移动。'
      action('复制图形', () => this.copySelection()); action('剪切图形', () => this.copySelection(true)); action('删除所选', () => this.deleteSelection())
      this.options.onSelection({ ...hit, title: `已选择 ${hits.length} 个对象`, detail, actions }); return
    }
    const unit = this.unit(hit)
    if (unit) {
      action('规划路线', () => this.startRoute(hit))
      const rotate = (delta: number) => {
        const value = ((unit.rotation ?? 0) + delta + 360) % 360
        if (hit.type === 'operator') p.onRotateOperator(hit.id, value)
        if (hit.type === 'vehicle') p.onRotateVehicle(hit.id, value)
        if (hit.type === 'building') p.onRotateBuilding(hit.id, value)
        if (hit.type === 'team') p.onRotateTeamMarker(hit.id, value)
      }
      if (hit.type !== 'support') {
        action('左转 15°', () => rotate(-15)); action('右转 15°', () => rotate(15))
        action(unit.fireLineEnabled ? '隐藏枪线' : '显示枪线', () => {
          if (hit.type === 'operator') p.onToggleOperatorFireLine(hit.id)
          if (hit.type === 'vehicle') p.onToggleVehicleFireLine(hit.id)
          if (hit.type === 'building') p.onToggleBuildingFireLine(hit.id)
          if (hit.type === 'team') p.onToggleTeamFireLine(hit.id)
        })
      }
      if (unit.team && hit.type !== 'operator') action('更换小队', () => {
        const team = (['A', 'B', 'C', 'D', 'E'] as OperatorTeam[])[(['A', 'B', 'C', 'D', 'E'].indexOf(unit.team!) + 1) % 5]
        if (hit.type === 'vehicle') p.onChangeVehicleTeam(hit.id, team)
        if (hit.type === 'building') p.onChangeBuildingTeam(hit.id, team)
        if (hit.type === 'team') p.onChangeTeamMarkerTeam(hit.id, team)
      })
      if (hit.type === 'vehicle') action('切换阵营', () => p.onToggleVehicleSide(hit.id))
      if (hit.type === 'building') action('切换阵营', () => p.onToggleBuildingSide(hit.id))
      if (hit.type === 'operator') {
        const operator = unit as OperatorUnit
        detail = `${profileOf(operator.operatorId).name} · ${operator.status === 'killed' ? '阵亡' : operator.status === 'injured' ? '重伤' : '存活'}；拖动部署位置。`
        action('修改代号', () => { const name = window.prompt('修改干员代号', operator.name); if (name?.trim()) p.onOperatorRename(hit.id, name.trim()) })
        action('切换状态', () => p.onOperatorStatusChange(hit.id, operator.status === 'alive' ? 'injured' : operator.status === 'injured' ? 'killed' : 'alive'))
        action('更换干员', () => {
          this.options.onSelection({ ...hit, detail: '选择该兵棋使用的干员。', actions: [...OPERATOR_PROFILES.map((profile) => ({ label: profile.name, run: () => { p.onOperatorChange(hit.id, profile.id); this.reportSelection() } })), { label: '返回', run: () => this.reportSelection() }] })
        })
        for (const skill of operatorSkillsOf(operator.operatorId)) if (skill.kind !== 'passive') action(skill.name, () => p.onOperatorSkillUse(hit.id, skill.slot))
      }
      action(hit.type === 'operator' ? '撤下干员' : '删除', () => this.deleteSelection())
    } else if (hit.type === 'drawing') {
      detail = '拖动整体移动；拖动数字手柄调整顶点。Ctrl+C / X / V 复制、剪切和粘贴。'
      action(this.isLocked(hit) ? '解锁图形' : '锁定图形', () => this.patchFeatureProperties(hit.id, { locked: !this.isLocked(hit) }))
      action('应用当前画笔样式', () => this.styleSelection())
      action('复制', () => this.copySelection()); action('剪切', () => this.copySelection(true)); action('粘贴', () => this.pasteSelection())
      action('旋转 15°', () => this.transformDrawing(15, 1)); action('放大', () => this.transformDrawing(0, 1.15)); action('缩小', () => this.transformDrawing(0, 1 / 1.15))
      const textFeature = parseFeatures(p.state.drawings[p.view]).features.find((f, i) => featureId(f, i) === hit.id && f.properties?.type === 'text')
      if (textFeature) action('编辑文字', () => { const text = window.prompt('编辑地图标注文字', String(textFeature.properties?.text ?? '')); if (text != null) this.patchFeatureProperties(hit.id, { text }) })
      action('删除', () => this.deleteSelection())
    } else if (hit.type === 'route') {
      const route = p.routes.find((r) => r.uid === hit.id)
      if (route) {
        detail = `${ORDER_NAMES[ORDERS.indexOf(route.orderType)]} · ${STATUS_NAMES[STATUSES.indexOf(route.status)]}；拖动编号手柄调整途经点。`
        action('行动指令', () => this.options.onSelection({ ...hit, detail: '选择行动指令。', actions: ORDERS.map((orderType, i) => ({ label: ORDER_NAMES[i], run: () => p.onUpdateRoute(hit.id, { orderType }) })) }))
        action('切换状态', () => p.onUpdateRoute(hit.id, { status: STATUSES[(STATUSES.indexOf(route.status) + 1) % STATUSES.length] }))
        action('直线 / 曲线', () => p.onUpdateRoute(hit.id, { geometryType: route.geometryType === 'curve' ? 'straight' : 'curve' }))
        action('切换线型', () => p.onUpdateRoute(hit.id, { lineStyle: route.lineStyle === 'solid' ? 'dashed' : route.lineStyle === 'dashed' ? 'dotted' : 'solid' }))
        action('反转路线', () => p.onUpdateRoute(hit.id, { waypoints: [...route.waypoints].reverse(), anchorMode: 'free', teamMarkerUid: '', anchorOperatorUid: undefined, anchorVehicleUid: undefined, anchorBuildingUid: undefined }))
        action('创建分支', () => this.startRoute({ ...hit, latlng: route.waypoints[route.waypoints.length - 1], index: route.waypoints.length - 1 }, route))
        action('复制路线', () => p.onCreateRoute({ ...structuredClone(route), uid: uid('route'), name: `${route.name} 副本`, createdAt: Date.now() }))
        action('插入途经点', () => { const points = [...route.waypoints]; if (points.length > 1) points.splice(points.length - 1, 0, centerOf(points.slice(-2))); p.onUpdateRoute(hit.id, { waypoints: points }) })
        action('删除路线', () => this.deleteSelection())
      }
    } else if (hit.type === 'point') {
      detail = '据点归属、占领进度与右侧据点面板同步。'
      action('设为我方', () => p.onObjectiveStateChange(hit.stageId!, hit.id, { owner: p.view, capturingSide: null, progress: 100 }))
      action('设为中立', () => p.onObjectiveStateChange(hit.stageId!, hit.id, { owner: 'neutral', capturingSide: p.view, progress: 0 }))
      action('设为敌方', () => p.onObjectiveStateChange(hit.stageId!, hit.id, { owner: p.view === 'attack' ? 'defense' : 'attack', capturingSide: null, progress: 100 }))
    } else if (hit.type === 'spawn') detail = '在底部部署栏选择载具。'
    else if (hit.type === 'refresh' && p.modeData) {
      detail = '沿用现有模式的刷新条件与消耗记录。'
      const point = p.modeData.vehicleRefreshPoints.find((q) => q.uid === hit.id)
      if (point) for (const rule of p.modeData.vehicleRefreshRules.filter((r) => r.refreshPointUid === point.uid && isVehicleRefreshRuleInStage(r, { stages: this.stages, currentStageIndex: this.stageIndex }))) {
        const evaluation = evaluateVehicleRefreshRule(rule, p.battleContext, { stages: this.stages, currentStageIndex: this.stageIndex })
        const used = p.usedVehicleRefreshRuleIds.includes(rule.uid)
        if (used) action(`恢复 ${rule.vehicle.name}`, () => p.onRestoreVehicleRefresh(rule.uid))
        else if (evaluation.eligible) action(`部署 ${rule.vehicle.name}`, () => p.onDeployVehicleRefresh(rule, point, false))
        else action(`强制部署 ${rule.vehicle.name}`, () => { if (window.confirm('当前刷新条件未满足，仍要手动强制部署此载具？')) p.onDeployVehicleRefresh(rule, point, true) })
      }
    } else if (hit.type === 'skill' || hit.type === 'connection') action('删除', () => this.deleteSelection())
    if (this.options.onOpenFlat && ['drawing', 'route', 'operator', 'skill'].includes(hit.type)) action('平面精细编辑', this.options.onOpenFlat)
    this.options.onSelection({ ...hit, detail, actions })
  }

  private patchFeatureProperties(id: string, properties: Record<string, unknown>): void {
    const p = this.props
    if (p) this.commitFeatures(parseFeatures(p.state.drawings[p.view]).features.map((f, i) => featureId(f, i) === id && (f.properties?.locked !== true || 'locked' in properties) ? { ...f, properties: { ...f.properties, ...properties } } : f))
  }
  private styleSelection(): void {
    const p = this.props
    if (!p) return
    for (const hit of this.selected.values()) if (hit.type === 'drawing') this.patchFeatureProperties(hit.id, { color: p.draw.color, weight: p.draw.weight, dash: p.draw.dash, fillColor: p.draw.fillColor, fillEnabled: p.draw.fillEnabled, arrowSize: p.draw.arrowSize, arrowStyle: p.draw.arrowStyle })
  }
  private transformDrawing(degrees: number, scale: number): void {
    const p = this.props
    if (!p) return
    const ids = new Set([...this.selected.values()].filter((h) => h.type === 'drawing').map((h) => h.id)), fc = parseFeatures(p.state.drawings[p.view])
    const center = centerOf(fc.features.filter((f, i) => ids.has(featureId(f, i))).flatMap(positionsOf)), a = degrees * Math.PI / 180
    this.commitFeatures(fc.features.map((f, i) => {
      if (!ids.has(featureId(f, i))) return f
      if (f.properties?.locked === true) return f
      const next = mapFeature(f, (q) => { const x = (q[0] - center[0]) * scale, y = (q[1] - center[1]) * scale; return [center[0] + x * Math.cos(a) - y * Math.sin(a), center[1] + x * Math.sin(a) + y * Math.cos(a)] })
      if (next.properties?.type === 'circle') { const rx = Number(next.properties.radius ?? 1), ry = Number(next.properties.radiusY ?? rx); next.properties.radius = rx * scale; next.properties.radiusY = ry * scale }
      return next
    }))
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || !this.props) return
    const target = event.target as HTMLElement | null
    if (target?.closest('input,textarea,select,[contenteditable="true"]')) return
    if (event.key === 'Escape') { this.cancel(); this.props.onTool('pan'); return }
    if (this.draft && event.key === 'Enter') { event.preventDefault(); this.finishRoute(); return }
    if (event.key === 'Delete' || event.key === 'Backspace') { if (this.selected.size) { event.preventDefault(); this.deleteSelection() }; return }
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'c' && this.selected.size) { event.preventDefault(); this.copySelection() }
      if (event.key.toLowerCase() === 'x' && this.selected.size) { event.preventDefault(); this.copySelection(true) }
      if (event.key.toLowerCase() === 'v' && this.clipboard.length) { event.preventDefault(); this.pasteSelection() }
    }
  }
}
