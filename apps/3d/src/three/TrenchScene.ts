import * as THREE from 'three'
import { applyCatalogAtlas, applyGroundDetail, applySourceAtlas } from './TrenchMaterials'
import type { CatalogAtlas, SourceAtlas } from './TrenchMaterials'
import { supportsThreeView } from '../config/mapSceneRegistry'
import { TrenchCloseups } from './TrenchCloseups'
import type { CloseupBudget } from './TrenchCloseups'
import { applySurfaceDetail } from './SurfaceDetail'
import { TrenchInstanceCuller } from './TrenchInstanceCuller'
import { StaticSceneCollider, type ScenePhase } from './StaticSceneCollider'
import { TrenchOriginalAssets } from './TrenchOriginalAssets'
import type { OriginalManifest } from './TrenchOriginalAssets'
import { loadSourceImage, releaseTexture } from './SourceTextureResidency'
import { TrenchTerrainChunks } from './TrenchTerrainChunks'
import type { SourceStreamingManifest } from './SourceStreaming'
import type { SourceSceneBudget } from './AdaptiveQuality'
import { applyTextureDisplayLods } from './TextureDisplayLods'
import type { TextureDisplayCatalog } from './TextureDisplayLods'
import { TRENCH_SCENE_URL as ROOT, fetchSceneFile, parseSceneJson, readSceneJson } from './TrenchSceneAssets'
import { loadTrenchColorBootstrap } from './TrenchColorBootstrap'
import { TerrainOpenings } from './TerrainOpenings'
import { EXPLORER_EYE_HEIGHT } from './ExplorerCamera'
import trenchTerrainOpenings from '../config/trenchTerrainOpenings.json'
import { TrenchZiplineLayer, trenchZiplineBufferUrl } from './TrenchZiplineLayer'
import { loadFastStartPlan } from './TrenchFastStart'
import { readCatalogGeometry, readGzip } from './SceneBuffer'
import { SceneBufferWorker } from './SceneBufferWorker'

interface BufferRange { byteOffset: number; count: number; componentType?: 'uint16' | 'uint32' | 'float32'; min?: number[]; scale?: number[] }
interface MeshGeometry {
  id: string | number
  positions: BufferRange; normals: BufferRange; indices: BufferRange
  uvs?: BufferRange; tiles?: BufferRange
}
interface SceneMesh extends MeshGeometry { name: string; material: string | number; instances: BufferRange; overview?: BufferRange; phase?: ScenePhase }
interface PickPart { box: THREE.Box3; start: number; count: number; overviewStart: number; overviewCount: number }

// Before the event, C1 spans the crater on a model floor, not the heightfield.
// Use just the ground-storey faces for overlays and map picking. The full
// geometry (including the upper storey and roof) remains in the walk collider.
const warehouseDecks = new Set([
  'SM_H_Gibraltar_Building_WareHouse_04A_Ground',
  'SM_H_Gibraltar_Building_WareHouse_04B_Ground',
  'SM_H_Gibraltar_Ground_S3_BigEvent_01A',
])
class WarehouseFloor {
  private readonly bounds = new THREE.Box3()
  private readonly faces: THREE.Triangle[] = []
  private readonly ray = new THREE.Ray()
  private readonly hit = new THREE.Vector3()

  add(positions: Float32Array, indices: Uint16Array | Uint32Array, matrices: Float32Array) {
    const matrix = new THREE.Matrix4(), normal = new THREE.Vector3()
    for (let i = 0; i < matrices.length; i += 16) {
      matrix.fromArray(matrices, i)
      const vertices = Array.from({length: positions.length / 3}, (_, j) =>
        new THREE.Vector3().fromArray(positions, j * 3).applyMatrix4(matrix))
      const ground = new THREE.Box3().setFromPoints(vertices).min.y
      for (let j = 0; j < indices.length; j += 3) {
        const face = new THREE.Triangle(vertices[indices[j]], vertices[indices[j+1]], vertices[indices[j+2]])
        if (Math.max(face.a.y,face.b.y,face.c.y) > ground + .55 || Math.abs(face.getNormal(normal).y) < .7) continue
        this.faces.push(face)
        this.bounds.expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c)
      }
    }
  }

  private distance(): number {
    let nearest = Infinity
    for (const {a,b,c} of this.faces) {
      if (this.ray.intersectTriangle(a,b,c,false,this.hit)) nearest = Math.min(nearest,this.hit.distanceToSquared(this.ray.origin))
    }
    return Math.sqrt(nearest)
  }

  height(x: number, z: number, terrain: number): number {
    const {min,max} = this.bounds
    if (x < min.x || x > max.x || z < min.z || z > max.z || terrain >= max.y) return terrain
    this.ray.origin.set(x,max.y+1,z)
    this.ray.direction.set(0,-1,0)
    return Math.max(terrain,this.ray.origin.y - this.distance())
  }

  intersect(ray: THREE.Ray, scale: number): THREE.Vector3 | null {
    this.ray.copy(ray)
    this.ray.origin.y /= scale
    this.ray.direction.y /= scale
    this.ray.direction.normalize()
    if (!this.ray.intersectsBox(this.bounds)) return null
    const distance = this.distance()
    if (!Number.isFinite(distance)) return null
    const point = this.ray.at(distance, new THREE.Vector3())
    point.y *= scale
    return point
  }
}

// A render batch can span several city blocks. Keep the individual bounds
// so a single press only tests triangles along its ray, at the displayed LOD.
function boundBatchPicking(mesh: THREE.Mesh, parts: PickPart[]) {
  const local = new THREE.Ray(), inverse = new THREE.Matrix4()
  const geometry = mesh.geometry
  mesh.raycast = (caster, hits) => {
    local.copy(caster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert())
    const {start,count} = geometry.drawRange
    try {
      for (const part of parts) {
        if (!local.intersectsBox(part.box)) continue
        if (start === 0) geometry.setDrawRange(part.start,part.count)
        else geometry.setDrawRange(part.overviewStart,part.overviewCount)
        THREE.Mesh.prototype.raycast.call(mesh,caster,hits)
      }
    } finally { geometry.setDrawRange(start,count) }
  }
}
export interface TrenchManifest {
  openings?: { divisions: number; rows: number[][] }
  mapId?: string
  registration?: 'calibrated'
  version: number
  metersPerMapUnit: number
  terrain: { url: string; width: number; height: number; step: number; minX: number; minZ: number; minHeight: number; maxHeight: number; textureUrl?: string; detailTextureUrl?: string; componentType?: string; heightOffset?: number; heightScale?: number }
  geometry: { url: string; additionalUrls?: string[]; meshes: SceneMesh[]; atlas?: SourceAtlas; colorAtlas?: CatalogAtlas; detail?: { url: string; meshes: MeshGeometry[] }; closeupUrl?: string; objectsUrl?: string; originalUrl?: string; streamingUrl?:string; textureLodUrl?:string; textureBootstrapUrl?:string; fastStartUrl?:string }
  materials: { id: string | number; color: string | number | number[]; roughness: number; metalness: number }[]
  stats: Record<string, number | string>
  limitations: string[]
}

export { readGzip } from './SceneBuffer'

export class TrenchScene {
  private readonly baseUrl: string
  private readonly catalog: boolean
  private activePhase: ScenePhase = 'standard'
  private readonly phaseMeshes = new Map<THREE.Mesh, ScenePhase>()
  private warehouseFloor?: WarehouseFloor
  catalogGeometryBytes = 0
  catalogTextureBytes = 0
  /** Decode square catalog textures at the device budget, before GPU upload. */
  textureLimit = Infinity
  private overviewRanges: { geometry: THREE.BufferGeometry; detail: number; distant: number }[] = []
  private overviewActive = false
  // All interactive views use the same compact catalog. Only offline source
  // validation tools opt into the archived, full-resolution Trench pipeline.
  constructor(private readonly mapId = 'trench', pipeline: 'catalog' | 'archive' = 'catalog') {
    if (!supportsThreeView(mapId)) throw new Error('当前地图未接入 3D')
    this.catalog = pipeline === 'catalog' || mapId !== 'trench'
    this.baseUrl = mapId === 'trench' ? ROOT + (this.catalog ? 'compact/' : '') : '/scene/' + mapId + '/'
  }
  readonly collision = new StaticSceneCollider()
  readonly root = new THREE.Group()
  readonly pickable: THREE.Mesh[] = []
  terrainMesh: THREE.Mesh | null = null
  manifest: TrenchManifest | null = null
  heights: Float32Array | null = null
  exaggeration = 1
  displayRevision = 0
  sourceRestorationIssues = 0
  pendingResources = false
  get metersPerMapUnit() { return this.manifest?.metersPerMapUnit ?? 4.6875 }
  get mapSurface() { return this.groundTexture }
  get sourceTextureStats() { return this.original?.textureStats ?? null }
  get sourceVisibleInstances() { return this.original?.stats.visibleInstances ?? 0 }
  get sourceDisplayStats(){return this.original?.stats??null}
  get terrainDisplayStats(){return this.terrainChunks?.stats??null}
  private terrainChunks:TrenchTerrainChunks|null=null
  private openings: TerrainOpenings | null = null
  private ziplineLayer: TrenchZiplineLayer | null = null
  private bufferWorker: SceneBufferWorker | null = null
  readonly renderStats = { batches: 0, instances: 0, triangles: 0, fineModels: 0, detailInstances: 0, detailTriangles: 0 }
  private materials: THREE.MeshStandardMaterial[] = []
  private textures: THREE.Texture[] = []
  private groundTexture: THREE.Texture | null = null
  private groundDetailEnabled = { value: 1 }
  private detailGroundTexture: THREE.Texture | null = null
  private baseTerrainGeometry: THREE.BufferGeometry | null = null
  private fineTerrainGeometry: THREE.BufferGeometry | null = null
  private fineTerrainMesh: THREE.Mesh | null = null
  private fineTerrainCenter: [number, number] | null = null
  private baseTerrainIndices: Uint32Array | null = null
  private terrainPatchVisible = false
  private detailObjects = new Map<string | number, { object: THREE.InstancedMesh; base: THREE.BufferGeometry; fine?: THREE.BufferGeometry }>()
  private detailLoad: Promise<void> | null = null
  private fineTerrainLoad: Promise<void> | null = null
  private sourceObjects = new Map<string | number,THREE.InstancedMesh>()
  private closeups: TrenchCloseups | null = null
  private instanceCuller: TrenchInstanceCuller | null = null
  private closeupDetailEnabled = { value: 1 }
  private loaded = false
  private loadSignal?: AbortSignal
  private mode = 'material'
  private original: TrenchOriginalAssets | null = null
  private disposed = false

  /** The C1 warehouse and crater are separate sublevels. Return true only
   * when we had to relocate a first-person eye beneath a newly restored floor. */
  setMajorEvent(active: boolean, explorerEye?: THREE.Vector3): boolean {
    const next = active ? 'event' : 'standard'
    if (this.mapId !== 'flashpoint' || this.disposed || next === this.activePhase) return false
    this.activePhase = next
    this.collision.setPhase(next)
    this.phaseMeshes.forEach((phase, mesh) => { mesh.visible = phase === next })
    this.displayRevision++
    if (next !== 'standard' || !explorerEye || !this.warehouseFloor) return false
    // Don't sweep the player through a solid ceiling: the level just changed.
    // Outside the actual deck triangles no placement changes, even inside its AABB.
    const deck = this.warehouseFloor.height(explorerEye.x, explorerEye.z, -Infinity)
    const standingY = deck * this.exaggeration + EXPLORER_EYE_HEIGHT
    if (!Number.isFinite(deck) || explorerEye.y >= standingY) return false
    explorerEye.y = standingY
    return true
  }

  private addSceneMesh(mesh: THREE.Mesh, phase?: ScenePhase): void {
    if (phase) {
      this.phaseMeshes.set(mesh, phase)
      mesh.visible = phase === this.activePhase
      mesh.userData.phase = phase
    }
    this.root.add(mesh)
  }

  sampleHeight(x: number, z: number): number {
    const terrain = this.manifest?.terrain
    if (!terrain || !this.heights) return 0
    const fx = THREE.MathUtils.clamp((x - terrain.minX) / terrain.step, 0, terrain.width - 1.001)
    const fz = THREE.MathUtils.clamp((z - terrain.minZ) / terrain.step, 0, terrain.height - 1.001)
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    const at = (dx: number, dz: number) => this.heights![(iz + dz) * terrain.width + ix + dx]
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(at(0, 0), at(1, 0), tx), THREE.MathUtils.lerp(at(0, 1), at(1, 1), tx), tz)
  }

  /** Height of the actual displayed triangles (coarse grid or current fine
   * patch), for eye-height navigation and depth-tested ground boundaries. */
  sampleDisplayHeight(x: number, z: number): number {
    if(this.terrainChunks)return this.terrainChunks.sampleDisplayHeight(x,z)
    const terrain = this.manifest?.terrain
    if (!terrain || !this.heights) return 0
    const interpolate = (step: number, minX: number, minZ: number, size: number, at: (ix: number, iz: number) => number) => {
      const fx = THREE.MathUtils.clamp((x-minX)/step,0,size-.000001), fz = THREE.MathUtils.clamp((z-minZ)/step,0,size-.000001)
      const ix = Math.floor(fx), iz = Math.floor(fz), u = fx-ix, v = fz-iz
      return u+v <= 1 ? at(ix,iz)*(1-u-v)+at(ix+1,iz)*u+at(ix,iz+1)*v
        : at(ix,iz+1)*(1-u)+at(ix+1,iz)*(1-v)+at(ix+1,iz+1)*(u+v-1)
    }
    if (this.terrainPatchVisible && this.fineTerrainCenter && this.fineTerrainGeometry) {
      const minX = terrain.minX+(this.fineTerrainCenter[0]-32)*4, minZ = terrain.minZ+(this.fineTerrainCenter[1]-32)*4
      if (x>=minX && x<=minX+256 && z>=minZ && z<=minZ+256) {
        const positions = this.fineTerrainGeometry.getAttribute('position')
        return interpolate(2,minX,minZ,128,(ix,iz)=>positions.getY(iz*129+ix))
      }
    }
    if (this.original || this.catalog) return interpolate(terrain.step,terrain.minX,terrain.minZ,terrain.width-1,(ix,iz)=>this.heights![iz*terrain.width+ix])
    return interpolate(4,terrain.minX,terrain.minZ,300,(ix,iz)=>this.heights![iz*2*terrain.width+ix*2])
  }

  placementHeight = (x: number, z: number): number => {
    let height = this.sampleDisplayHeight(x, z)
    if (this.warehouseFloor && this.activePhase === 'standard') height = this.warehouseFloor.height(x,z,height)
    return height * this.exaggeration
  }

  toWorld = (lat: number, lng: number, lift = 0): THREE.Vector3 => {
    const scale = this.metersPerMapUnit
    const x = (lng - 128) * scale, z = (-lat - 128) * scale
    return new THREE.Vector3(x, this.placementHeight(x,z) + lift, z)
  }

  toLatLng(point: THREE.Vector3): [number, number] {
    const scale = this.metersPerMapUnit
    return [-point.z / scale - 128, point.x / scale + 128]
  }

  displayHeightVersionAt = (x: number, z: number): number | undefined => this.terrainChunks?.displayHeightVersionAt(x,z)

  isTerrainOpening(x: number,z: number): boolean { return this.openings?.contains(x,z) ?? false }

  /** When walking underneath the landscape, keep using the floor under the
   * camera rather than teleporting to the heightfield above its head. */
  explorationFloor = (x: number,z: number,previous?: THREE.Vector3,spawnFromY?: number): number => {
    const surface=this.sampleDisplayHeight(x,z)*this.exaggeration
    if (this.catalog && !this.openings) {
      const top = previous ? previous.y - EXPLORER_EYE_HEIGHT + .55 : spawnFromY ?? surface
      return this.collision.floorBelow(x, z, top, surface, this.exaggeration) ?? surface
    }
    if(!this.openings)return surface
    const low=this.explorationBase, open=this.openings.contains(x,z)
    if (!previous) {
      const top = spawnFromY ?? surface+.35
      return this.collision.floorBelow(x,z,top,open || top<surface ? low : surface,this.exaggeration) ?? surface
    }
    const feet=previous.y-EXPLORER_EYE_HEIGHT, step=.55
    const previousSurface=this.sampleDisplayHeight(previous.x,previous.z)*this.exaggeration
    const fromExterior=!this.openings.contains(previous.x,previous.z)&&feet>=previousSurface-.25
    const ground=(!open&&(fromExterior||surface<=feet+step))?surface:low
    const support=this.collision.floorBelow(x,z,feet+step,Math.max(ground,feet-6),this.exaggeration)
    if (support != null) return Math.max(ground,support)
    // Don't fall through a missing floor. A deep shaft may have a valid
    // landing farther down than a single walking step can search.
    if (ground === low) return this.collision.floorBelow(x,z,feet+step,low,this.exaggeration) ?? surface
    return ground
  }
  get explorationBase(): number { return Math.min(-64, (this.manifest?.terrain.minHeight ?? -20)*2-18) }

  /** Intersect the same stage-dependent surface used by overlays. */
  raycastSurface(ray: THREE.Ray): THREE.Vector3 | null {
    const ground = this.raycastTerrain(ray)
    if (!this.warehouseFloor || this.activePhase !== 'standard') return ground
    const floor = this.warehouseFloor.intersect(ray, this.exaggeration)
    return floor && (!ground || floor.distanceToSquared(ray.origin) < ground.distanceToSquared(ray.origin)) ? floor : ground
  }

  private raycastTerrain(ray: THREE.Ray): THREE.Vector3 | null {
    const terrain = this.manifest?.terrain
    if (!terrain || !this.heights) return null
    const bounds = [
      [terrain.minX, terrain.minX + (terrain.width - 1) * terrain.step],
      [terrain.minHeight * this.exaggeration - 1, terrain.maxHeight * this.exaggeration + 1],
      [terrain.minZ, terrain.minZ + (terrain.height - 1) * terrain.step],
    ]
    let near = 0, far = Infinity
    for (let axis = 0; axis < 3; axis++) {
      const origin = ray.origin.getComponent(axis), direction = ray.direction.getComponent(axis)
      if (Math.abs(direction) < 1e-9) { if (origin < bounds[axis][0] || origin > bounds[axis][1]) return null; continue }
      const a = (bounds[axis][0] - origin) / direction, b = (bounds[axis][1] - origin) / direction
      near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b))
      if (near > far) return null
    }
    const difference = (t: number) => ray.origin.y + ray.direction.y * t - this.sampleDisplayHeight(ray.origin.x+ray.direction.x*t,ray.origin.z+ray.direction.z*t) * this.exaggeration
    const step = Math.min(far - near || 1, terrain.step / Math.max(.05, Math.hypot(ray.direction.x, ray.direction.z)))
    let previous = near
    const entryHeight = difference(previous)
    if (entryHeight < -1e-6) return null // The ray entered the box below the rendered surface, not at a ground hit.
    const visibleHit=(t:number):THREE.Vector3|null=>{
      const point=ray.at(t,new THREE.Vector3())
      return this.isTerrainOpening(point.x,point.z)?null:point
    }
    if (entryHeight <= 0) return visibleHit(previous)
    while (previous < far) {
      const next = Math.min(far, previous + step)
      if (difference(next) <= 0) {
        let low = previous, high = next
        for (let i = 0; i < 18 && high-low > .00025; i++) { const middle = (low + high) / 2; if (difference(middle) > 0) low = middle; else high = middle }
        return visibleHit((low + high) / 2)
      }
      previous = next
    }
    return null
  }

  async load(onProgress: (message: string, progress: number) => void, signal: AbortSignal): Promise<void> {
    onProgress('读取三维地图索引', 0.04)
    const decodedManifest = await readSceneJson<TrenchManifest>('manifest.json', signal, this.baseUrl)
    if (this.disposed || signal.aborted) return
    this.manifest = decodedManifest
    const manifest = this.manifest
    if (this.catalog) {
      const { terrain, geometry } = manifest
      if (manifest.mapId !== this.mapId || manifest.registration !== 'calibrated' || manifest.version !== 1 ||
          !geometry?.colorAtlas || !geometry.meshes?.length || geometry.originalUrl || !terrain?.textureUrl ||
          !terrain.url?.endsWith('.json') || !Array.isArray(geometry.additionalUrls) ||
          terrain.width !== terrain.height || !(manifest.metersPerMapUnit > 0) ||
          Math.abs((terrain.width-1)*terrain.step - manifest.metersPerMapUnit*256) > .001) {
        throw new Error('三维场景索引与当前地图或标定不一致')
      }
    }
    if (![1, 2, 3].includes(manifest.version)) throw new Error('地图资源版本不受支持')
    this.loadSignal = signal
    let originalManifest: OriginalManifest | null = null
    let streaming:SourceStreamingManifest|undefined
    const { originalUrl, streamingUrl, textureLodUrl, textureBootstrapUrl, fastStartUrl } = manifest.geometry
    let nativeSha='',streamSha=''
    if (originalUrl) {
      const bytes = async (url:string) => (await fetchSceneFile(url, signal)).arrayBuffer()
      const [originalBytes, streamBytes] = await Promise.all([bytes(originalUrl),streamingUrl?bytes(streamingUrl):undefined])
      originalManifest = await parseSceneJson<OriginalManifest>(originalUrl, () => JSON.parse(new TextDecoder().decode(originalBytes)))
      if (this.disposed || signal.aborted) return
      this.sourceRestorationIssues = originalManifest.unresolved?.length ?? 0
      manifest.terrain = originalManifest.terrain
      if(streamingUrl&&streamBytes){
        streaming = await parseSceneJson<SourceStreamingManifest>(streamingUrl, () => JSON.parse(new TextDecoder().decode(streamBytes)))
        const digest=await crypto.subtle.digest('SHA-256',originalBytes)
        nativeSha=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('')
        if(streaming.version!==1||streaming.sourceManifestSha256!==nativeSha)throw new Error('显示层级与源场景版本不一致，请重新生成 streaming 资源。')
        if(textureLodUrl||textureBootstrapUrl||fastStartUrl){
          const digest=await crypto.subtle.digest('SHA-256',streamBytes)
          streamSha=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('')
        }
        if(textureLodUrl){
          const catalog = await readSceneJson<TextureDisplayCatalog>(textureLodUrl, signal)
          const images=applyTextureDisplayLods(catalog,{...originalManifest.textures,...streaming.textures},nativeSha,streamSha)
          originalManifest.textures=Object.fromEntries(Object.keys(originalManifest.textures).map(id=>[id,images[id]]))
          streaming.textures=Object.fromEntries(Object.keys(streaming.textures).map(id=>[id,images[id]]))
        }
      }
    }
    onProgress('展开地形与共享模型', 0.15)
    const [heightBuffer, geometryBuffer] = await Promise.all([
      readGzip(manifest.terrain.url, signal, this.baseUrl),
      originalManifest ? new ArrayBuffer(0) : this.catalog
        ? readCatalogGeometry(manifest.geometry, Number(manifest.stats.rawBytes), signal, this.baseUrl)
        : readGzip(manifest.geometry.url, signal, this.baseUrl),
    ])
    if (this.disposed || signal.aborted) return
    this.heights = manifest.terrain.componentType === 'uint16-le'
      ? Float32Array.from(new Uint16Array(heightBuffer), value => value * manifest.terrain.heightScale! + manifest.terrain.heightOffset!)
      : new Float32Array(heightBuffer)
    if (this.heights.length !== manifest.terrain.width * manifest.terrain.height) {
      throw new Error('地形高度数据长度异常')
    }
    const t = manifest.terrain
    if (this.catalog && manifest.openings) {
      const {divisions,rows} = manifest.openings
      if (!Number.isInteger(divisions) || divisions<1 || divisions>8 || t.minX!==t.minZ)
        throw new Error('三维地形洞口网格不匹配')
      this.openings = new TerrainOpenings(rows,t.minX,t.step/divisions)
    }
    if (this.mapId === 'trench' && (this.catalog || (originalManifest && streaming))) {
      // The same 1 m mask fits the native and compact grids. Do not scale
      // openings to fit a different crop or round them to a whole 2 m cell.
      if (t.minX !== -600 || t.minZ !== -600 || t.width !== t.height ||
          ![1,2].includes(t.step) || (t.width-1)*t.step !== 1200) throw new Error('堑壕战地形与通道坐标不匹配')
      this.openings = new TerrainOpenings(trenchTerrainOpenings.rows)
      try {
        const ziplines = await readGzip(trenchZiplineBufferUrl,signal)
        if (this.disposed || signal.aborted) return
        this.ziplineLayer = new TrenchZiplineLayer(ziplines)
        this.ziplineLayer.setMode(this.mode)
        this.root.add(this.ziplineLayer.group)
      } catch (error) {
        if (this.disposed || signal.aborted) return
        this.sourceRestorationIssues++
        console.warn('原始滑索模型读取失败，保留其余场景',error)
      }
    }
    if(originalManifest&&streaming){
      const [fast,bootstrap]=await Promise.all([
        fastStartUrl?loadFastStartPlan(fastStartUrl,nativeSha,streamSha,signal).catch(error=>{
          if(!signal.aborted&&!this.disposed)console.warn('快速加载清单不可用，继续使用原始场景',error)
          return undefined
        }):undefined,
        textureBootstrapUrl?loadTrenchColorBootstrap(textureBootstrapUrl,{...originalManifest.textures,...streaming.textures},nativeSha,streamSha,readGzip,signal):undefined,
      ])
      if(this.disposed||signal.aborted){bootstrap?.dispose();return}
      const bufferRead=fast?(this.bufferWorker=new SceneBufferWorker(signal)).read:readGzip
      this.original=new TrenchOriginalAssets(this.root,this.collision)
      await this.original.load(originalManifest,bufferRead,signal,onProgress,streaming,bootstrap,fast)
      if(this.disposed||signal.aborted)return
      this.terrainChunks=new TrenchTerrainChunks(streaming.terrain,this.original.texturePool!,this.sampleHeight.bind(this),t.minHeight,t.maxHeight,this.openings??undefined)
      this.root.add(this.terrainChunks.group)
      this.renderStats.instances=this.original.stats.instances;this.renderStats.triangles=this.original.stats.triangles;this.renderStats.batches=this.original.stats.batches
      this.original.setMode(this.mode);this.terrainChunks.setMode(this.mode)
      this.loaded=true;onProgress('源场景与安全显示层级就绪',1);return
    }
    // Use a coarse display mesh while retaining the full 2m grid for sampling.
    const stride = originalManifest || this.catalog ? 1 : 2, cols = Math.ceil((t.width - 1) / stride), rows = Math.ceil((t.height - 1) / stride)
    const geometry = new THREE.PlaneGeometry((t.width - 1) * t.step, (t.height - 1) * t.step, cols, rows)
    geometry.rotateX(-Math.PI / 2)
    const positions = geometry.getAttribute('position')
    const colors = new Float32Array(positions.count * 3), color = new THREE.Color()
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i), y = this.catalog ? this.heights[i] : this.sampleHeight(x, z)
      positions.setY(i, y)
      const fraction = (y - t.minHeight) / Math.max(1, t.maxHeight - t.minHeight)
      color.setHSL(0.33 - fraction * .26, .35, .28 + fraction * .32)
      color.toArray(colors, i * 3)
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.computeVertexNormals()
    this.openings?.cut(geometry, t.minX, t.minZ, cols, rows, t.step * stride)
    const ground = new THREE.MeshStandardMaterial({ color: '#aea894', roughness: .96, metalness: 0, side: THREE.DoubleSide })
    const terrain = new THREE.Mesh(geometry, ground)
    terrain.name = this.mapId + ':terrain'; terrain.receiveShadow = true
    this.terrainMesh = terrain
    this.baseTerrainGeometry = geometry
    this.baseTerrainIndices = new Uint32Array(geometry.index!.array)
    this.root.add(terrain); this.pickable.push(terrain); this.materials.push(ground)
    if (originalManifest) {
      this.original = new TrenchOriginalAssets(this.root, this.collision)
      await this.original.load(originalManifest, readGzip, signal, onProgress)
      if (this.disposed || signal.aborted) return
      const texture = await loadSourceImage(ROOT + t.textureUrl!, signal, true)
      if (this.disposed || signal.aborted) { releaseTexture(texture); return }
      texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 16
      ground.color.set('#ffffff'); ground.map = texture; ground.needsUpdate = true
      this.groundTexture = texture; this.textures.push(texture)
      this.renderStats.instances = this.original.stats.instances
      this.renderStats.triangles = this.original.stats.triangles
      this.renderStats.batches = this.original.stats.batches
      this.setMode(this.mode as 'material' | 'structure' | 'height')
      this.loaded = true; onProgress('原始精度地图就绪',1)
      return
    }
    const materialMap = new Map<string | number, THREE.MeshStandardMaterial>()
    manifest.materials.forEach(item => {
      let c: THREE.Color
      if (Array.isArray(item.color)) c = new THREE.Color().setRGB(item.color[0], item.color[1], item.color[2], THREE.SRGBColorSpace)
      else c = new THREE.Color(item.color)
      const material = new THREE.MeshStandardMaterial({ color: c, roughness: item.roughness ?? .9, metalness: item.metalness ?? 0,
        side: ['concrete','wood','metal','roof','fabric','sandbag'].includes(String(item.id)) ? THREE.DoubleSide : THREE.FrontSide })
      materialMap.set(item.id, material); this.materials.push(material)
    })
    onProgress('组装建筑、战壕与地图物件', .5)
    // Bake low-reuse meshes into spatial/material batches. Dense repeated types
    // remain instanced, keeping memory bounded and every source placement intact.
    const batches = new Map<string, { material: THREE.MeshStandardMaterial; meshes: SceneMesh[]; placements: number[]; vertices: number; indices: number }>()
    const decodedPositions = new Map<string | number, Float32Array>()
    const positionsOf = (mesh: SceneMesh): Float32Array => {
      let positions = decodedPositions.get(mesh.id)
      if (positions) return positions
      const range = mesh.positions
      positions = range.componentType === 'uint16'
        ? Float32Array.from(new Uint16Array(geometryBuffer, range.byteOffset, range.count * 3), (value, index) => value * range.scale![index % 3] + range.min![index % 3])
        : new Float32Array(geometryBuffer, range.byteOffset, range.count * 3)
      decodedPositions.set(mesh.id, positions)
      return positions
    }
    const matrix = new THREE.Matrix4(), normalMatrix = new THREE.Matrix3(), vertex = new THREE.Vector3(), normal = new THREE.Vector3()
    const detailIds = new Set(manifest.geometry.detail?.meshes.map(mesh => mesh.id))
    let index = 0
    for (const mesh of manifest.geometry.meshes) {
      if (signal.aborted || this.disposed) return
      const collisionIndices = mesh.indices.componentType === 'uint32'
        ? new Uint32Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
        : new Uint16Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
      const transforms = new Float32Array(geometryBuffer, mesh.instances.byteOffset, mesh.instances.count * 16)
      this.collision.add(mesh.id, positionsOf(mesh), collisionIndices, transforms, mesh.phase)
      if (mesh.phase === 'standard' && warehouseDecks.has(mesh.name)) {
        this.warehouseFloor ??= new WarehouseFloor()
        this.warehouseFloor.add(positionsOf(mesh), collisionIndices, transforms)
      }
      this.renderStats.instances += mesh.instances.count
      this.renderStats.triangles += mesh.indices.count / 3 * mesh.instances.count
      const copies = mesh.instances.count
      const merge = this.catalog
        ? copies===1 || (copies<8 && copies*mesh.positions.count<6000)
          || (this.mapId==='trench' && copies<22 && copies*mesh.positions.count<3400)
        : copies<32
      if (merge && !detailIds.has(mesh.id)) {
        for (let placement = 0; placement < mesh.instances.count; placement++) {
          const offset = placement * 16
          const key = `${mesh.material}:${Math.floor(transforms[offset + 12] / 256)}:${Math.floor(transforms[offset + 14] / 256)}${mesh.phase ? ':' + mesh.phase : ''}`
          let batch = batches.get(key)
          if (!batch) { batch = { material: materialMap.get(mesh.material) ?? ground, meshes: [], placements: [], vertices: 0, indices: 0 }; batches.set(key, batch) }
          batch.meshes.push(mesh); batch.placements.push(placement); batch.vertices += mesh.positions.count; batch.indices += mesh.indices.count
        }
        index++
        continue
      }
      const g = new THREE.BufferGeometry()
      const positionData = positionsOf(mesh)
      g.setAttribute('position', new THREE.BufferAttribute(positionData, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(geometryBuffer, mesh.normals.byteOffset, mesh.normals.count * 3), 3, true))
      const indexes = mesh.indices.componentType === 'uint32'
        ? new Uint32Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
        : new Uint16Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
      this.setIndices(g, indexes, mesh.overview ? this.distantIndices(mesh,geometryBuffer) : undefined)
      this.setSourceAttributes(g, mesh, geometryBuffer)
      g.computeBoundingSphere()
      const material = materialMap.get(mesh.material) ?? this.materials[1] ?? ground
      const instances = new THREE.InstancedMesh(g, material, mesh.instances.count)
      instances.instanceMatrix.array.set(transforms)
      instances.instanceMatrix.needsUpdate = true
      instances.name = mesh.name
      instances.castShadow = false
      instances.receiveShadow = false
      instances.computeBoundingSphere()
      this.addSceneMesh(instances, mesh.phase)
      this.sourceObjects.set(mesh.id,instances)
      if (detailIds.has(mesh.id)) this.detailObjects.set(mesh.id, { object: instances, base: g })
      index++
      if (index % 90 === 0) {
        onProgress(`组装地图物件 ${index} / ${manifest.geometry.meshes.length}`, .5 + index / manifest.geometry.meshes.length * .35)
        await new Promise<void>(resolve => setTimeout(resolve, 0))
      }
    }
    for (const [key, batch] of batches) {
      if (signal.aborted || this.disposed) return
      const positions = new Float32Array(batch.vertices * 3), normals = new Int8Array(batch.vertices * 3), indices = new Uint32Array(batch.indices)
      const distant = batch.meshes.some(m=>m.overview) ?
        new Uint32Array(batch.meshes.reduce((sum,m)=>sum+(m.overview??m.indices).count,0)) : undefined
      let distantOffset = 0
      const pickParts: PickPart[] = []
      const sourceUv = new Float32Array(batch.vertices * 2), sourceTile = this.catalog ? new Uint16Array(batch.vertices) : new Uint8Array(batch.vertices)
      let vertexOffset = 0, indexOffset = 0
      for (let part = 0; part < batch.meshes.length; part++) {
        const mesh = batch.meshes[part]
        const sourcePositions = positionsOf(mesh)
        const sourceNormals = new Int8Array(geometryBuffer, mesh.normals.byteOffset, mesh.normals.count * 3)
        const sourceIndices = mesh.indices.componentType === 'uint32' ? new Uint32Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count) : new Uint16Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
        const uv = this.decodeUv(mesh, geometryBuffer)
        if (uv) sourceUv.set(uv, vertexOffset * 2)
        if (mesh.tiles) sourceTile.set(this.decodeTiles(mesh.tiles,geometryBuffer), vertexOffset)
        matrix.fromArray(new Float32Array(geometryBuffer, mesh.instances.byteOffset + batch.placements[part] * 64, 16))
        normalMatrix.getNormalMatrix(matrix)
        const box = new THREE.Box3()
        pickParts.push({box, start:indexOffset, count:sourceIndices.length,
          overviewStart:indices.length+distantOffset, overviewCount:mesh.overview?.count ?? sourceIndices.length})
        for (let i = 0; i < mesh.positions.count; i++) {
          vertex.fromArray(sourcePositions, i * 3).applyMatrix4(matrix).toArray(positions, (vertexOffset + i) * 3)
          box.expandByPoint(vertex)
          normal.fromArray(sourceNormals, i * 3).applyMatrix3(normalMatrix).normalize()
          normals[(vertexOffset + i) * 3] = Math.round(normal.x * 127); normals[(vertexOffset + i) * 3 + 1] = Math.round(normal.y * 127); normals[(vertexOffset + i) * 3 + 2] = Math.round(normal.z * 127)
        }
        box.expandByScalar(.001) // Cover Float32 rounding at shared edges.
        for (let i = 0; i < sourceIndices.length; i++) indices[indexOffset++] = sourceIndices[i] + vertexOffset
        if (distant) {
          const low = mesh.overview ? this.distantIndices(mesh,geometryBuffer) : sourceIndices
          for (let i=0;i<low.length;i++) distant[distantOffset++]=low[i]+vertexOffset
        }
        vertexOffset += mesh.positions.count
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3)); geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true))
      this.setIndices(geometry,indices,distant)
      geometry.setAttribute('sourceUv', new THREE.BufferAttribute(sourceUv, 2)); geometry.setAttribute('sourceTile', new THREE.BufferAttribute(sourceTile, 1))
      geometry.computeBoundingSphere()
      const combined = new THREE.Mesh(geometry, batch.material); combined.name = `${this.mapId}-batch:${key}`
      combined.userData.placements = batch.meshes.length
      if (this.catalog) boundBatchPicking(combined,pickParts)
      combined.matrixAutoUpdate = false; this.addSceneMesh(combined, batch.meshes[0].phase)
      if (this.root.children.length % 12 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    this.renderStats.batches = this.root.children.length - 1
    if (this.catalog) {
      await this.loadCatalogTextures(manifest, signal, onProgress)
      return
    }
    if (t.textureUrl) {
      onProgress('铺设真实地表颜色', .9)
      try {
        const texture = await new THREE.TextureLoader().loadAsync(ROOT + t.textureUrl)
        if (this.disposed || signal.aborted) { texture.dispose(); return }
        texture.colorSpace = THREE.SRGBColorSpace
        texture.anisotropy = 8
        ground.color.set('#ffffff'); ground.map = texture; ground.needsUpdate = true
        this.groundTexture = texture
        this.textures.push(texture)
      } catch (error) { if (!signal.aborted) console.warn('地表底色读取失败，使用基础材质', error) }
    }
    if (manifest.geometry.atlas) {
      onProgress('恢复建筑与沙袋表面细节', .96)
      const atlas = manifest.geometry.atlas
      const loaded = await Promise.allSettled([atlas.colorUrl, atlas.normalUrl].map(url => new THREE.TextureLoader().loadAsync(ROOT + url)))
      const textures = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      if (this.disposed || signal.aborted) { textures.forEach(texture => texture.dispose()); return }
      this.textures.push(...textures)
      if (textures.length === 2) {
        textures[0].colorSpace = THREE.SRGBColorSpace
        textures.forEach(texture => { texture.anisotropy = 4; texture.needsUpdate = true })
        const averagePixels = new Uint8Array(atlas.grid * atlas.grid * 4)
        for (let i = 0; i < atlas.grid * atlas.grid; i++) {
          const destination = ((atlas.grid - 1 - Math.floor(i / atlas.grid)) * atlas.grid + i % atlas.grid) * 4
          averagePixels.set(atlas.averageColors.slice(i * 3, i * 3 + 3), destination); averagePixels[destination + 3] = 255
        }
        const average = new THREE.DataTexture(averagePixels, atlas.grid, atlas.grid, THREE.RGBAFormat)
        average.colorSpace = THREE.SRGBColorSpace; average.generateMipmaps = false
        average.minFilter = THREE.NearestFilter; average.magFilter = THREE.NearestFilter; average.needsUpdate = true
        this.textures.push(average)
        this.materials.slice(1).forEach(material => applySourceAtlas(material, atlas, textures[0], textures[1], average))
        applyGroundDetail(ground, atlas, textures[0], textures[1], this.groundDetailEnabled)
      } else console.warn('建筑细节图集读取失败，保留基础材质')
    }
    if (manifest.geometry.objectsUrl) {
      onProgress('补齐棚屋、围栏与地图道具',.98)
      const objects = await readSceneJson<{version:number;url:string;meshes:SceneMesh[]}>(manifest.geometry.objectsUrl, signal)
      if (objects.version!==1) throw new Error('场景构件版本不受支持')
      const buffer=await readGzip(objects.url,signal)
      if (this.disposed || signal.aborted) return
      for (const mesh of objects.meshes) {
        const p=mesh.positions,positions=Float32Array.from(new Uint16Array(buffer,p.byteOffset,p.count*3),(v,i)=>v*p.scale![i%3]+p.min![i%3])
        const indices=mesh.indices.componentType==='uint32'?new Uint32Array(buffer,mesh.indices.byteOffset,mesh.indices.count):new Uint16Array(buffer,mesh.indices.byteOffset,mesh.indices.count)
        const matrices=new Float32Array(buffer,mesh.instances.byteOffset,mesh.instances.count*16)
        const geometry=new THREE.BufferGeometry()
        geometry.setAttribute('position',new THREE.BufferAttribute(positions,3))
        geometry.setAttribute('normal',new THREE.BufferAttribute(new Int8Array(buffer,mesh.normals.byteOffset,mesh.normals.count*3),3,true))
        geometry.setIndex(new THREE.BufferAttribute(indices,1));this.setSourceAttributes(geometry,mesh,buffer);geometry.computeBoundingSphere()
        const object=new THREE.InstancedMesh(geometry,materialMap.get(mesh.material)??this.materials[1],mesh.instances.count)
        object.instanceMatrix.array.set(matrices);object.instanceMatrix.needsUpdate=true;object.name='component:'+mesh.name
        object.userData.supplement=true;object.computeBoundingSphere();this.root.add(object);this.sourceObjects.set(mesh.id,object)
        this.collision.add(mesh.id,positions,indices,matrices)
        this.renderStats.detailInstances+=mesh.instances.count
        this.renderStats.detailTriangles+=mesh.indices.count/3*mesh.instances.count
      }
      this.renderStats.batches=this.root.children.length-1
      this.renderStats.instances+=this.renderStats.detailInstances
      this.renderStats.triangles+=this.renderStats.detailTriangles
    }
    onProgress('地图就绪', 1)
    this.loaded = true
  }

  private distantIndices(mesh: SceneMesh, buffer: ArrayBuffer) {
    const type = mesh.indices.componentType === 'uint32' ? Uint32Array : Uint16Array
    return new type(buffer,mesh.overview!.byteOffset,mesh.overview!.count)
  }

  private setIndices(geometry: THREE.BufferGeometry, detail: Uint16Array | Uint32Array, distant?: Uint16Array | Uint32Array) {
    if (!distant) { geometry.setIndex(new THREE.BufferAttribute(detail,1)); return }
    const Index = detail instanceof Uint16Array ? Uint16Array : Uint32Array
    const combined = new Index(detail.length+distant.length)
    combined.set(detail); combined.set(distant,detail.length)
    geometry.setIndex(new THREE.BufferAttribute(combined,1))
    geometry.setDrawRange(0,detail.length)
    this.overviewRanges.push({geometry, detail:detail.length, distant:distant.length})
    geometry.userData.catalogLod = {detail:detail.length, distant:distant.length}
  }

  private async loadCatalogTextures(manifest: TrenchManifest, signal: AbortSignal, progress: (message: string, value: number) => void) {
    const atlas = manifest.geometry.colorAtlas!
    progress('加载地表与模型图集', .9)
    const loaded = await Promise.allSettled([
      loadSourceImage(this.baseUrl + manifest.terrain.textureUrl,signal,true,this.textureLimit < 2048 ? this.textureLimit : undefined),
      loadSourceImage(this.baseUrl + atlas.colorUrl,signal,false,this.textureLimit < atlas.size ? this.textureLimit : undefined),
    ])
    const textures = loaded.flatMap(item => item.status === 'fulfilled' ? [item.value] : [])
    if (this.disposed || signal.aborted || textures.length !== 2) {
      textures.forEach(releaseTexture)
      if (!this.disposed && !signal.aborted) throw new Error('地表或模型图集读取失败')
      return
    }
    this.textures.push(...textures)
    this.groundTexture = textures[0]
    textures[1].flipY = false
    for (const texture of textures) {
      texture.colorSpace = THREE.SRGBColorSpace
      texture.needsUpdate = true
      this.catalogTextureBytes += Math.ceil(texture.image.width * texture.image.height * 4 * 4/3)
    }
    this.root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return
      const g: THREE.BufferGeometry = node.geometry
      this.catalogGeometryBytes += g.index?.array.byteLength ?? 0
      for (const attr of Object.values(g.attributes)) this.catalogGeometryBytes += attr.array.byteLength
      if (node instanceof THREE.InstancedMesh) this.catalogGeometryBytes += node.instanceMatrix.array.byteLength
    })
    applyCatalogAtlas(this.materials[1], atlas, textures[1], manifest.metersPerMapUnit*128)
    this.setMode(this.mode as 'material' | 'structure' | 'height')
    this.loaded = true
    progress('地图就绪',1)
  }

  private decodeUv(mesh: MeshGeometry, buffer: ArrayBuffer): Float32Array | null {
    const uv = mesh.uvs
    return uv ? Float32Array.from(new Uint16Array(buffer, uv.byteOffset, uv.count * 2), (value, index) => value * uv.scale![index % 2] + uv.min![index % 2]) : null
  }

  private decodeTiles(range: BufferRange, buffer: ArrayBuffer) {
    const ArrayType = range.componentType === 'uint16' ? Uint16Array : Uint8Array
    return new ArrayType(buffer,range.byteOffset,range.count)
  }

  private setSourceAttributes(geometry: THREE.BufferGeometry, mesh: MeshGeometry, buffer: ArrayBuffer): void {
    const uv = this.decodeUv(mesh, buffer)
    if (uv) geometry.setAttribute('sourceUv', new THREE.BufferAttribute(uv, 2))
    if (mesh.tiles) geometry.setAttribute('sourceTile', new THREE.BufferAttribute(this.decodeTiles(mesh.tiles,buffer), 1))
  }

  /** Called by the existing demand-render loop; no timer or second animation loop. */
  update(camera: THREE.Camera, sharp: boolean, invalidate: () => void, closeup?: {enabled: boolean;smallTextures: boolean;budget: CloseupBudget;firstPerson?: boolean;viewportHeight?:number;uploadTexture?:(texture:THREE.Texture)=>void;sourceBudget?:SourceSceneBudget}): void {
    if (!this.loaded || this.disposed) return
    if (this.catalog) {
      if (this.overviewRanges.length) {
        const aboveGround = camera.position.y - this.sampleHeight(camera.position.x,camera.position.z)*this.exaggeration
        const low = closeup?.smallTextures && Number.isFinite(this.textureLimit)
        const distant = !closeup?.firstPerson && aboveGround > (low ? (this.overviewActive ? 130 : 170) : (this.overviewActive ? 235 : 285))
        if (distant !== this.overviewActive) {
          for (const range of this.overviewRanges) {
            range.geometry.setDrawRange(distant ? range.detail : 0, distant ? range.distant : range.detail)
          }
          this.overviewActive = distant
        }
      }
      if (!this.instanceCuller) this.instanceCuller = new TrenchInstanceCuller(this.root,this.sourceObjects,1)
      const minPixels = sharp ? 1.5 : closeup?.smallTextures && Number.isFinite(this.textureLimit) ? 4 : this.overviewActive && this.mapId==='skyport' ? 3 : 2.5
      this.instanceCuller.update(camera,true,closeup?.firstPerson ? 700 : Infinity,closeup?.viewportHeight ?? 1080,minPixels,this.overviewActive)
      return
    }
    if (this.original) {
      const requests=this.terrainChunks?.update(camera,closeup?.viewportHeight??1080)
      if(this.terrainChunks)this.displayRevision=this.terrainChunks.revision
      this.pendingResources=this.original.update(camera,closeup?.viewportHeight??1080,closeup?.uploadTexture??(()=>{}),invalidate,closeup?.sourceBudget,requests,this.terrainChunks?.stats.triangles??0,this.terrainChunks?.stats.geometryBytes??0,!closeup?.firstPerson)
      return
    }
    const position = camera.position
    const nearGround = position.y / this.exaggeration - this.sampleHeight(position.x, position.z) < 380
    const fineGround=sharp || Boolean(closeup?.firstPerson && closeup.budget.triangles>=120000)
    if (nearGround && !this.detailLoad) void this.refine(invalidate)
    if (nearGround && fineGround) {
      const hit = closeup?.firstPerson ? position : this.raycastSurface(new THREE.Ray(position, camera.getWorldDirection(new THREE.Vector3()))) ?? position
      // 256m patch aligned to the coarse 4m grid, recentered in 128m steps.
      const t = this.manifest!.terrain
      const cx = THREE.MathUtils.clamp(Math.round((hit.x - t.minX) / 128) * 32, 32, 268)
      const cz = THREE.MathUtils.clamp(Math.round((hit.z - t.minZ) / 128) * 32, 32, 268)
      if (!this.fineTerrainLoad && (!this.fineTerrainCenter || cx !== this.fineTerrainCenter[0] || cz !== this.fineTerrainCenter[1])) {
        this.fineTerrainLoad = this.makeFineTerrain(cx, cz).then(invalidate)
          .catch(error => { if (!this.disposed) console.warn('精细地形构建失败，保留基础地形', error) })
          .finally(() => { this.fineTerrainLoad = null })
      }
    }
    this.setTerrainPatchVisible(Boolean(fineGround && nearGround && this.fineTerrainGeometry))
    let triangles = Number(this.manifest!.stats.trianglesInstanced)+this.renderStats.detailTriangles, fineModels = 0
    for (const item of this.detailObjects.values()) {
      const sphere = item.object.boundingSphere
      const distance = sphere ? Math.max(0, Math.hypot(position.x - sphere.center.x, position.y / this.exaggeration - sphere.center.y, position.z - sphere.center.z) - sphere.radius) : Infinity
      const active = item.object.geometry === item.fine
      const useFine = item.fine && distance < (sharp ? 300 : 200) + (active ? 45 : 0)
      const next = useFine ? item.fine! : item.base
      if (item.object.geometry !== next) {
        item.object.geometry = next; item.object.boundingSphere = null; item.object.computeBoundingSphere()
      }
      if (useFine) { fineModels++; triangles += (item.fine!.index!.count - item.base.index!.count) / 3 * item.object.count }
    }
    this.renderStats.triangles = triangles
    this.renderStats.fineModels = fineModels
    const enhance=Boolean(closeup?.enabled && this.mode==='material')
    this.closeupDetailEnabled.value=enhance?1:0
    if (enhance && !this.closeups && this.manifest!.geometry.closeupUrl && this.loadSignal && position.y/this.exaggeration-this.sampleHeight(position.x,position.z)<140) {
      this.closeups=new TrenchCloseups(this.root,this.sourceObjects,this.manifest!.materials,this.loadSignal,readGzip,invalidate,texture=>{
        const categories=['stone','concrete','sandbag','wood','metal','soil','fabric','roof']
        this.materials.slice(1).forEach((material,i)=>applySurfaceDetail(material,texture,Math.max(0,categories.indexOf(String(this.manifest!.materials[i].id))),'vSourceWorld',this.closeupDetailEnabled))
        applySurfaceDetail(this.terrainMesh!.material as THREE.MeshStandardMaterial,texture,5,'vGroundPosition',this.closeupDetailEnabled)
      },(id,geometry)=>this.collision.refine(id,geometry.getAttribute('position').array as Float32Array,geometry.index!.array as Uint16Array | Uint32Array))
      void this.closeups.load(this.manifest!.geometry.closeupUrl,closeup!.smallTextures)
    }
    this.closeups?.update(camera,enhance,closeup?.budget??{instances:0,triangles:0,distance:0})
    if (closeup?.firstPerson && !this.instanceCuller) this.instanceCuller=new TrenchInstanceCuller(this.root,this.sourceObjects)
    this.instanceCuller?.update(camera,Boolean(closeup?.firstPerson))
  }

  /** Share one pending/completed load per scene; cancellation never mutates a disposed scene. */
  refine(invalidate: () => void = () => {}): Promise<void> {
    if (this.original || this.catalog) return Promise.resolve()
    if (this.detailLoad) return this.detailLoad
    if (!this.loaded || this.disposed) return Promise.resolve()
    this.detailLoad = (async () => {
      const detail = this.manifest?.geometry.detail
      if (detail) {
        try {
          const buffer = await readGzip(detail.url, this.loadSignal)
          if (this.disposed || this.loadSignal?.aborted) return
          for (const mesh of detail.meshes) {
            const item = this.detailObjects.get(mesh.id)
            if (!item) continue
            const geometry = new THREE.BufferGeometry(), range = mesh.positions
            const positions = Float32Array.from(new Uint16Array(buffer, range.byteOffset, range.count * 3), (value, index) => value * range.scale![index % 3] + range.min![index % 3])
            geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
            geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buffer, mesh.normals.byteOffset, mesh.normals.count * 3), 3, true))
            geometry.setIndex(new THREE.BufferAttribute(mesh.indices.componentType === 'uint32' ? new Uint32Array(buffer, mesh.indices.byteOffset, mesh.indices.count) : new Uint16Array(buffer, mesh.indices.byteOffset, mesh.indices.count), 1))
            this.setSourceAttributes(geometry, mesh, buffer)
            geometry.computeBoundingSphere()
            this.collision.refine(mesh.id,positions,geometry.index!.array as Uint16Array | Uint32Array)
            item.fine = geometry
          }
          invalidate()
        } catch (error) { if (!this.disposed && !this.loadSignal?.aborted) console.warn('近景模型读取失败，保留基础模型', error) }
      }
      const url = this.manifest?.terrain.detailTextureUrl
      if (url && !this.disposed && !this.loadSignal?.aborted) {
        try {
          const texture = await new THREE.TextureLoader().loadAsync(ROOT + url)
          if (this.disposed || this.loadSignal?.aborted) { texture.dispose(); return }
          texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8
          this.detailGroundTexture = texture; this.textures.push(texture)
          if (this.mode !== 'height') {
            const ground = this.terrainMesh!.material as THREE.MeshStandardMaterial
            ground.map = texture; ground.needsUpdate = true
          }
          invalidate()
        } catch (error) { if (!this.disposed && !this.loadSignal?.aborted) console.warn('精细地表读取失败，保留基础地表', error) }
      }
    })()
    return this.detailLoad
  }

  private setTerrainPatchVisible(visible: boolean): void {
    if (this.fineTerrainMesh) this.fineTerrainMesh.visible = visible
    if (this.terrainPatchVisible === visible || !this.baseTerrainGeometry || !this.baseTerrainIndices) return
    this.terrainPatchVisible = visible
    this.displayRevision++
    const index = this.baseTerrainGeometry.index!
    index.array.set(this.baseTerrainIndices)
    if (visible && this.fineTerrainCenter) {
      const [cx, cz] = this.fineTerrainCenter
      // Degenerate only the coarse cells covered by the fine patch. All
      // other terrain remains at 4m, with one additional bounded draw call.
      for (let row = cz - 32; row < cz + 32; row++) index.array.fill(0, (row * 300 + cx - 32) * 6, (row * 300 + cx + 32) * 6)
    }
    index.needsUpdate = true
    this.renderStats.batches = this.root.children.length - 1 - (visible ? 0 : this.fineTerrainMesh ? 1 : 0)
  }

  private async makeFineTerrain(cx: number, cz: number): Promise<void> {
    const t = this.manifest!.terrain
    const geometry = new THREE.PlaneGeometry(256, 256, 128, 128)
    geometry.rotateX(-Math.PI / 2)
    const positions = geometry.getAttribute('position'), uv = geometry.getAttribute('uv'), colors = new Float32Array(positions.count * 3), color = new THREE.Color()
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i) + t.minX + cx * 4, z = positions.getZ(i) + t.minZ + cz * 4
      const row = Math.floor(i / 129), col = i % 129
      let y = this.sampleHeight(x, z)
      // Odd edge vertices lie on the adjacent coarse edge, preventing cracks.
      if ((row === 0 || row === 128) && col % 2) y = (this.sampleHeight(x - 2, z) + this.sampleHeight(x + 2, z)) / 2
      if ((col === 0 || col === 128) && row % 2) y = (this.sampleHeight(x, z - 2) + this.sampleHeight(x, z + 2)) / 2
      positions.setX(i, x); positions.setZ(i, z)
      positions.setY(i, y)
      uv.setXY(i, (x - t.minX) / 1200, 1 - (z - t.minZ) / 1200)
      const fraction = (y - t.minHeight) / Math.max(1, t.maxHeight - t.minHeight)
      color.setHSL(.33 - fraction * .26, .35, .28 + fraction * .32).toArray(colors, i * 3)
      if (i % 8000 === 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        if (this.disposed || this.loadSignal?.aborted) { geometry.dispose(); return }
      }
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3)); geometry.computeVertexNormals(); geometry.computeBoundingSphere()
    const coarseNormals = this.baseTerrainGeometry!.getAttribute('normal'), fineNormals = geometry.getAttribute('normal')
    const normal = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3()
    for (let i = 0; i < positions.count; i++) {
      const row = Math.floor(i / 129), col = i % 129
      if (row !== 0 && row !== 128 && col !== 0 && col !== 128) continue
      const fx = (positions.getX(i) - t.minX) / 4, fz = (positions.getZ(i) - t.minZ) / 4
      const ix = Math.min(299, Math.floor(fx)), iz = Math.min(299, Math.floor(fz))
      a.fromBufferAttribute(coarseNormals, iz * 301 + ix).lerp(b.fromBufferAttribute(coarseNormals, iz * 301 + ix + 1), fx - ix)
      normal.fromBufferAttribute(coarseNormals, (iz + 1) * 301 + ix).lerp(b.fromBufferAttribute(coarseNormals, (iz + 1) * 301 + ix + 1), fx - ix)
      normal.lerp(a, 1 - (fz - iz)).normalize()
      fineNormals.setXYZ(i, normal.x, normal.y, normal.z)
    }
    // Restore the old coarse area before cutting the new patch on the next frame.
    this.setTerrainPatchVisible(false)
    this.fineTerrainGeometry?.dispose()
    this.fineTerrainGeometry = geometry
    this.fineTerrainCenter = [cx, cz]
    if (!this.fineTerrainMesh) {
      this.fineTerrainMesh = new THREE.Mesh(geometry, this.terrainMesh!.material)
      this.fineTerrainMesh.name = '堑壕战近景地形'; this.fineTerrainMesh.visible = false
      this.root.add(this.fineTerrainMesh)
    } else this.fineTerrainMesh.geometry = geometry
  }

  setExaggeration(value: number): void {
    this.exaggeration = value
    this.root.scale.y = value
  }

  setMode(mode: 'material' | 'structure' | 'height'): void {
    if (mode === this.mode && this.loaded) return
    this.mode = mode
    this.original?.setMode(mode)
    this.terrainChunks?.setMode(mode)
    this.ziplineLayer?.setMode(mode)
    this.groundDetailEnabled.value = mode === 'material' ? 1 : 0
    const ground = this.terrainMesh?.material as THREE.MeshStandardMaterial | undefined
    if (ground) {
      ground.vertexColors = mode === 'height'
      ground.map = mode === 'height' ? null : this.detailGroundTexture ?? this.groundTexture
      ground.color.set(mode === 'structure' ? '#78878a' : '#ffffff')
      ground.wireframe = mode === 'structure'
      ground.needsUpdate = true
    }
    for (const material of this.materials.slice(1)) {
      material.wireframe = mode === 'structure'
      material.transparent = mode === 'height'
      material.opacity = mode === 'height' ? .24 : 1
      material.depthWrite = mode !== 'height'
      material.needsUpdate = true
    }
  }

  dispose(): void {
    this.disposed = true
    this.loaded = false
    this.bufferWorker?.dispose();this.bufferWorker=null
    this.original?.dispose(); this.original = null
    this.terrainChunks?.dispose();this.terrainChunks=null
    this.ziplineLayer?.dispose();this.ziplineLayer=null
    this.collision.dispose()
    this.instanceCuller?.dispose();this.instanceCuller=null
    this.closeups?.dispose();this.closeups=null
    this.sourceObjects.forEach(object => object.dispose())
    this.sourceObjects.clear()
    this.phaseMeshes.clear()
    this.warehouseFloor = undefined
    this.overviewRanges.length = 0
    const geometries = new Set<THREE.BufferGeometry>()
    this.root.traverse(object => { if (object instanceof THREE.Mesh) geometries.add(object.geometry) })
    if (this.baseTerrainGeometry) geometries.add(this.baseTerrainGeometry)
    if (this.fineTerrainGeometry) geometries.add(this.fineTerrainGeometry)
    this.detailObjects.forEach(item => { geometries.add(item.base); if (item.fine) geometries.add(item.fine) })
    geometries.forEach(geometry => geometry.dispose())
    this.detailObjects.clear()
    this.materials.forEach(material => material.dispose())
    this.textures.forEach(releaseTexture)
    this.materials.length = 0; this.textures.length = 0; this.pickable.length = 0
    this.heights = null; this.manifest = null; this.terrainMesh = null; this.openings = null
    this.sourceRestorationIssues = 0
    this.pendingResources = false
    this.baseTerrainGeometry = null; this.fineTerrainGeometry = null
    this.baseTerrainIndices = null; this.fineTerrainMesh = null; this.fineTerrainCenter = null
    this.groundTexture = null; this.detailGroundTexture = null
    this.root.clear()
  }
}
