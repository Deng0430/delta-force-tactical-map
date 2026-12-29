import * as THREE from 'three'
import type { MapViewProps } from '../components/MapView'
import type { VehicleItem } from '../types'
import { teamOf } from '../../../2d/src/config/operators'
import { isVehicleRefreshRuleInStage } from '../../../2d/src/utils/vehicleRefreshRuntime'

interface VehicleRecord {
  url: string; vertexCount: number; indexCount: number; indexType: string
  min: number[]; scale: number[]; bounds: number[][]
  positionOffset: number; normalOffset: number; colorOffset: number; indexOffset: number
}
interface VehicleManifest { version: number; vehicles: Record<string, VehicleRecord> }
interface GroundOptions {
  scene: THREE.Scene
  toWorld: (lat: number, lng: number) => THREE.Vector3
  sampleHeight: (x: number, z: number) => number
  invalidate: () => void
}
interface GroundRing { line: THREE.LineLoop; lat: number; lng: number; center: THREE.Vector3; radius: number; drawnRadius?: number }
interface GroundVehicle { group: THREE.Group; key: string; lat: number; lng: number }

/** Exact UI stays in the original Leaflet components. This layer contains only
 * terrain position rings and shared source vehicle meshes, with no UI picking. */
export class ThreeGroundLayer {
  readonly group = new THREE.Group()
  private readonly rings = new Map<string, GroundRing>()
  private readonly vehicles = new Map<string, GroundVehicle>()
  private readonly geometries = new Map<string, THREE.BufferGeometry>()
  private readonly pending = new Map<string, Promise<THREE.BufferGeometry | null>>()
  private manifest: Promise<VehicleManifest> | null = null
  private readonly controller = new AbortController()
  private readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88, metalness: .18, side: THREE.DoubleSide })
  private disposed = false
  private lastProps: MapViewProps | null = null
  private version = ''
  private surfaceRevision = -1
  private surfaceExaggeration = NaN
  private readonly inView = new THREE.Vector3()
  private activeLoads = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly options: GroundOptions) {
    options.scene.add(this.group); this.group.name = 'ground-positions-and-vehicles'
    window.addEventListener('mobile-route-anchor-drag', this.previewDrag)
    window.addEventListener('unit-rotation-preview', this.previewRotation)
  }

  private previewDrag = (event: Event) => {
    if (!this.group.visible) return
    const detail = (event as CustomEvent<{ kind: string; uid: string; lat: number; lng: number }>).detail
    if (!detail || !Number.isFinite(detail.lat) || !Number.isFinite(detail.lng)) return
    const ring = this.rings.get(`${detail.kind}:${detail.uid}`)
    if (ring) {
      ring.lat = detail.lat; ring.lng = detail.lng; ring.center.copy(this.options.toWorld(ring.lat,ring.lng))
      this.positionRing(ring,ring.drawnRadius ?? ring.radius)
    }
    const vehicle = detail.kind === 'vehicle' ? this.vehicles.get(detail.uid) : undefined
    if (vehicle) {
      vehicle.lat = detail.lat; vehicle.lng = detail.lng
      vehicle.group.position.copy(this.options.toWorld(detail.lat,detail.lng))
    }
    this.options.invalidate()
  }
  private previewRotation = (event: Event) => {
    if (!this.group.visible) return
    const detail = (event as CustomEvent<{ uid: string; rotation: number | null }>).detail
    const item = detail && this.vehicles.get(detail.uid)
    if (!item || !this.lastProps) return
    const rotation = detail.rotation ?? this.lastProps.state.vehicles[this.lastProps.view].find(v=>v.uid===detail.uid)?.rotation ?? 0
    item.group.rotation.y = Math.PI/2 - THREE.MathUtils.degToRad(rotation); this.options.invalidate()
  }

  static modelKey(vehicle: Pick<VehicleItem, 'name' | 'category'>): string {
    const name = vehicle.name.toLowerCase()
    if (/gtq|轻型坦克/.test(name)) return 'gtq35'
    if (/防空|lav.?aa/.test(name)) return 'lav-aa'
    if (/fsv|突击炮/.test(name)) return 'fsv'
    if (/m1|主战坦克/.test(name)) return 'mbt'
    if (/lav|步战/.test(name)) return 'ifv'
    if (/全地形|atv/.test(name)) return 'atv'
    if (/两栖|aav/.test(name)) return 'aav'
    if (/轻型战术|lsov/.test(name)) return 'lsov'
    if (/突击车|orv/.test(name)) return 'orv'
    if (/ah-|突击直升|武装直升/.test(name)) return 'ah64'
    if (/侦察直升|mh-/.test(name)) return 'littlebird'
    if (/运输直升|csv-|鱼鹰/.test(name)) return 'transport'
    if (/f-45|战斗机/.test(name)) return 'f35'
    if (/攻击艇|ucb/.test(name)) return 'attackboat'
    if (/冲锋舟/.test(name)) return 'assaultboat'
    if (/摩托艇/.test(name)) return 'motorboat'
    return ({ tank: 'mbt', ifv: 'ifv', apc: 'aav', recon: 'orv', helo: 'littlebird', water: 'motorboat', supply: 'assaultboat' } as const)[vehicle.category]
  }

  private async loadGeometry(key: string): Promise<THREE.BufferGeometry | null> {
    if (this.geometries.has(key)) return this.geometries.get(key)!
    if (this.pending.has(key)) return this.pending.get(key)!
    const request = (async () => {
      if (this.activeLoads >= 2) await new Promise<void>(resolve => this.waiting.push(resolve))
      else this.activeLoads++
      try {
        if (this.disposed) return null
        this.manifest ??= fetch('/scene/vehicles/manifest.json', { signal: this.controller.signal }).then(async response => {
          if (!response.ok) throw new Error('载具资源索引读取失败')
          return await response.json() as VehicleManifest
        })
        const manifest = await this.manifest, item = manifest.vehicles[key]
        if (!item || this.disposed) return null
        const response = await fetch('/scene/vehicles/' + item.url, { signal: this.controller.signal })
        if (!response.ok) throw new Error('载具模型读取失败')
        const envelope = await response.json() as { encoding: string; data: string }
        if (envelope.encoding !== 'gzip-base64') throw new Error('载具数据格式异常')
        const native = Uint8Array as typeof Uint8Array & { fromBase64?: (data: string) => Uint8Array<ArrayBuffer> }
        const bytes = native.fromBase64 ? native.fromBase64(envelope.data) : Uint8Array.from(atob(envelope.data), char => char.charCodeAt(0))
        const buffer = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
        if (this.disposed) return null
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(new Uint16Array(buffer, item.positionOffset, item.vertexCount * 3), (value, i) => value * item.scale[i % 3] + item.min[i % 3]), 3))
        geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buffer, item.normalOffset, item.vertexCount * 3), 3, true))
        const colors = new Uint8Array(buffer, item.colorOffset, item.vertexCount * 3), linear = new Float32Array(colors.length), color = new THREE.Color()
        for (let i = 0; i < item.vertexCount; i++) color.setRGB(colors[i*3]/255, colors[i*3+1]/255, colors[i*3+2]/255, THREE.SRGBColorSpace).toArray(linear, i*3)
        geometry.setAttribute('color', new THREE.BufferAttribute(linear, 3))
        geometry.setIndex(new THREE.BufferAttribute(item.indexType === 'uint32' ? new Uint32Array(buffer, item.indexOffset, item.indexCount) : new Uint16Array(buffer, item.indexOffset, item.indexCount), 1))
        geometry.computeBoundingSphere(); geometry.computeBoundingBox()
        this.geometries.set(key, geometry)
        return geometry
      } catch (error) { if (!this.disposed && !this.controller.signal.aborted) console.warn(`载具 ${key} 模型不可用，保留原兵棋与位置圈`, error); return null }
      finally { const next = this.waiting.shift(); if (next) next(); else this.activeLoads-- }
    })()
    this.pending.set(key, request)
    return request
  }

  update(props: MapViewProps, force = false): void {
    this.lastProps = props
    const list = props.state.vehicles?.[props.view] ?? []
    const signature = JSON.stringify([props.view, props.wargame.enabled, props.layers.vehicleRefresh, props.modeData?.vehicleRefreshPoints, props.modeData?.vehicleRefreshRules, props.modeData?.stages, props.modeStageId, props.capturedStageIndex, props.operators, props.teams, props.buildings, props.fieldSupports, list])
    if (!force && signature === this.version) return
    this.version = signature
    const desired = new Set<string>()
    const addRing = (id: string, lat: number, lng: number, color: string, radius: number) => {
      desired.add(id)
      let item = this.rings.get(id)
      if (!item) {
        const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(48 * 3), 3))
        const line = new THREE.LineLoop(geometry, new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: .95 }))
        line.name = `ground-ring:${id}`; line.renderOrder = 100
        item = { line, lat, lng, radius, center: new THREE.Vector3() }; this.rings.set(id, item); this.group.add(line)
      }
      item.lat = lat; item.lng = lng; item.radius = radius; item.center.copy(this.options.toWorld(lat,lng))
      ;(item.line.material as THREE.LineBasicMaterial).color.set(color)
      this.positionRing(item, radius)
    }
    const colorOf = (side: string, team?: string) => side === props.view ? team ? teamOf(team as Parameters<typeof teamOf>[0]).color : '#01ff84' : '#e0453a'
    if (props.wargame.enabled) {
      for (const unit of props.operators) if (unit.lat != null && unit.lng != null) addRing('operator:'+unit.uid, unit.lat, unit.lng, colorOf(unit.side, unit.team), .75)
      for (const unit of props.teams) if (unit.lat != null && unit.lng != null) addRing('team:'+unit.uid, unit.lat, unit.lng, colorOf(unit.side, unit.team), 1)
      for (const unit of props.buildings) if (unit.lat != null && unit.lng != null) addRing('building:'+unit.uid, unit.lat, unit.lng, colorOf(unit.side, unit.team), 1.4)
      for (const unit of props.fieldSupports) if (unit.lat != null && unit.lng != null) addRing('support:'+unit.uid, unit.lat, unit.lng, colorOf(unit.side), 1.2)
    }
    const vehicleIds = new Set<string>()
    for (const vehicle of list) {
      vehicleIds.add(vehicle.uid)
      addRing('vehicle:'+vehicle.uid, vehicle.lat, vehicle.lng, colorOf(vehicle.side, vehicle.team), 1.8)
      const key = ThreeGroundLayer.modelKey(vehicle)
      let item = this.vehicles.get(vehicle.uid)
      if (item && item.key !== key) { this.group.remove(item.group); this.vehicles.delete(vehicle.uid); item = undefined }
      if (!item) {
        const group = new THREE.Group(); group.name = 'deployed-vehicle:'+vehicle.uid
        item = { group, key, lat: vehicle.lat, lng: vehicle.lng }; this.vehicles.set(vehicle.uid, item); this.group.add(group)
        const expected = item
        void this.loadGeometry(key).then(geometry => {
          if (!geometry || this.disposed || this.vehicles.get(vehicle.uid) !== expected) return
          const mesh = new THREE.Mesh(geometry, this.material); mesh.name = `source-vehicle:${key}`
          expected.group.add(mesh); this.options.invalidate()
        })
      }
      item.lat = vehicle.lat; item.lng = vehicle.lng
      item.group.position.copy(this.options.toWorld(vehicle.lat, vehicle.lng))
      item.group.rotation.y = Math.PI / 2 - THREE.MathUtils.degToRad(vehicle.rotation ?? 0)
    }
    for (const [id, item] of this.vehicles) if (!vehicleIds.has(id)) { this.group.remove(item.group); this.vehicles.delete(id) }
    const stages = props.modeData?.stages ?? props.stages, currentStageIndex = props.modeStageId ? Math.max(0, stages.findIndex(s => s.id === props.modeStageId)) : props.capturedStageIndex
    if (props.layers.vehicleRefresh && props.modeData) {
      for (const point of props.modeData.vehicleRefreshPoints) {
        const rules = props.modeData.vehicleRefreshRules.filter(rule => rule.refreshPointUid === point.uid && isVehicleRefreshRuleInStage(rule, { stages, currentStageIndex }))
        if (rules.length) addRing('refresh:'+point.uid, point.lat, point.lng, '#88d6e8', 1.25)
      }
    }
    for (const [id, item] of this.rings) if (!desired.has(id)) {
      this.group.remove(item.line); item.line.geometry.dispose(); (item.line.material as THREE.Material).dispose(); this.rings.delete(id)
    }
    this.options.invalidate()
  }

  private positionRing(item: GroundRing, radius: number): void {
    item.drawnRadius = radius
    const { center } = item, position = item.line.geometry.getAttribute('position')
    for (let i = 0; i < position.count; i++) {
      const angle = i * Math.PI * 2 / position.count, x = center.x + Math.cos(angle) * radius, z = center.z + Math.sin(angle) * radius
      position.setXYZ(i, x, this.options.sampleHeight(x, z), z)
    }
    position.needsUpdate = true; item.line.geometry.computeBoundingSphere()
  }
  updateFrame(camera: THREE.PerspectiveCamera, height: number, revision: number, exaggeration: number, exploring = false): void {
    const terrainChanged = revision !== this.surfaceRevision || exaggeration !== this.surfaceExaggeration
    this.surfaceRevision = revision; this.surfaceExaggeration = exaggeration
    const focalPixels = camera.projectionMatrix.elements[5] * Math.max(1,height) / 2
    for (const item of this.rings.values()) {
      const material = item.line.material as THREE.LineBasicMaterial
      material.depthTest = exploring
      item.line.position.y = exploring ? .04 : 0
      if (terrainChanged) item.center.copy(this.options.toWorld(item.lat,item.lng))
      const depth = -this.inView.copy(item.center).applyMatrix4(camera.matrixWorldInverse).z
      const radius = Math.max(item.radius, Math.min(5, depth * 3.5 / focalPixels))
      if (terrainChanged || item.drawnRadius == null || Math.abs(item.drawnRadius-radius) > .025) this.positionRing(item, radius)
    }
    if (terrainChanged) for (const vehicle of this.vehicles.values()) vehicle.group.position.copy(this.options.toWorld(vehicle.lat,vehicle.lng))
  }
  refresh(): void { if (this.lastProps) this.update(this.lastProps, true) }
  dispose(): void {
    this.disposed = true; this.controller.abort()
    window.removeEventListener('mobile-route-anchor-drag', this.previewDrag); window.removeEventListener('unit-rotation-preview', this.previewRotation)
    this.rings.forEach(item => { item.line.geometry.dispose(); (item.line.material as THREE.Material).dispose() })
    this.geometries.forEach(geometry => geometry.dispose()); this.material.dispose()
    this.rings.clear(); this.geometries.clear(); this.vehicles.clear(); this.pending.clear(); this.group.clear(); this.options.scene.remove(this.group)
  }
}
