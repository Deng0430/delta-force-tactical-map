import * as THREE from 'three'
import { applyGroundDetail, applySourceAtlas } from './TrenchMaterials'
import type { SourceAtlas } from './TrenchMaterials'
import { TrenchCloseups } from './TrenchCloseups'
import type { CloseupBudget } from './TrenchCloseups'
import { applySurfaceDetail } from './SurfaceDetail'
import { TrenchInstanceCuller } from './TrenchInstanceCuller'

interface BufferRange { byteOffset: number; count: number; componentType?: 'uint16' | 'uint32' | 'float32'; min?: number[]; scale?: number[] }
interface MeshGeometry {
  id: string | number
  positions: BufferRange; normals: BufferRange; indices: BufferRange
  uvs?: BufferRange; tiles?: BufferRange
}
interface SceneMesh extends MeshGeometry { name: string; material: string | number; instances: BufferRange }
export interface TrenchManifest {
  version: number
  metersPerMapUnit: number
  terrain: { url: string; width: number; height: number; step: number; minX: number; minZ: number; minHeight: number; maxHeight: number; textureUrl?: string; detailTextureUrl?: string; componentType?: string; heightOffset?: number; heightScale?: number }
  geometry: { url: string; meshes: SceneMesh[]; atlas?: SourceAtlas; detail?: { url: string; meshes: MeshGeometry[] }; closeupUrl?: string }
  materials: { id: string | number; color: string | number | number[]; roughness: number; metalness: number }[]
  stats: Record<string, number | string>
  limitations: string[]
}

const ROOT = '/scene/trench/'

export async function readGzip(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(ROOT + url, { signal })
  if (!response.ok) throw new Error(`地图数据读取失败 (${response.status})`)
  let bytes: Uint8Array<ArrayBuffer>
  if (url.endsWith('.json')) {
    // JSON envelopes avoid archive interception by browser download managers.
    const payload = await response.json() as { encoding: string; data: string }
    if (payload.encoding !== 'gzip-base64' || typeof payload.data !== 'string') throw new Error('地图数据封装格式异常')
    const native = Uint8Array as typeof Uint8Array & { fromBase64?: (value: string) => Uint8Array<ArrayBuffer> }
    if (native.fromBase64) bytes = native.fromBase64(payload.data)
    else {
      const decoded = atob(payload.data)
      bytes = new Uint8Array(decoded.length)
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
    }
  } else bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length) throw new Error('地图数据响应为空，请重新加载。')
  // Static hosts sometimes transparently decompress .gz files. Accept both forms.
  if (bytes[0] !== 31 || bytes[1] !== 139) return bytes.buffer
  if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持地图数据解压，请使用新版 Chrome 或 Edge。')
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

export class TrenchScene {
  readonly root = new THREE.Group()
  readonly pickable: THREE.Mesh[] = []
  terrainMesh: THREE.Mesh | null = null
  manifest: TrenchManifest | null = null
  heights: Float32Array | null = null
  exaggeration = 1
  displayRevision = 0
  readonly renderStats = { batches: 0, instances: 0, triangles: 0, fineModels: 0 }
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
  private disposed = false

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
    return interpolate(4,terrain.minX,terrain.minZ,300,(ix,iz)=>this.heights![iz*2*terrain.width+ix*2])
  }

  toWorld = (lat: number, lng: number, lift = 0): THREE.Vector3 => {
    const scale = this.manifest?.metersPerMapUnit ?? 4.6875
    const x = (lng - 128) * scale, z = (-lat - 128) * scale
    return new THREE.Vector3(x, this.sampleHeight(x, z) * this.exaggeration + lift, z)
  }

  toLatLng(point: THREE.Vector3): [number, number] {
    const scale = this.manifest?.metersPerMapUnit ?? 4.6875
    return [-point.z / scale - 128, point.x / scale + 128]
  }

  /** Intersect the height field directly instead of testing 180,000 triangles. */
  raycastSurface(ray: THREE.Ray): THREE.Vector3 | null {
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
    const difference = (t: number) => ray.origin.y + ray.direction.y * t - this.sampleHeight(ray.origin.x + ray.direction.x * t, ray.origin.z + ray.direction.z * t) * this.exaggeration
    const step = Math.min(far - near || 1, terrain.step / Math.max(.05, Math.hypot(ray.direction.x, ray.direction.z)))
    let previous = near
    if (difference(previous) <= 0) return ray.at(previous, new THREE.Vector3())
    while (previous < far) {
      const next = Math.min(far, previous + step)
      if (difference(next) <= 0) {
        let low = previous, high = next
        for (let i = 0; i < 14; i++) { const middle = (low + high) / 2; if (difference(middle) > 0) low = middle; else high = middle }
        return ray.at((low + high) / 2, new THREE.Vector3())
      }
      previous = next
    }
    return null
  }

  async load(onProgress: (message: string, progress: number) => void, signal: AbortSignal): Promise<void> {
    onProgress('读取堑壕战地图索引', 0.04)
    const response = await fetch(ROOT + 'manifest.json', { signal })
    if (!response.ok) throw new Error('堑壕战地图资源未找到，请运行 scripts/build_trench_web_assets.py 重新生成。')
    this.manifest = await response.json() as TrenchManifest
    const manifest = this.manifest
    if (![1, 2, 3].includes(manifest.version)) throw new Error('地图资源版本不受支持')
    this.loadSignal = signal
    onProgress('展开地形与共享模型', 0.15)
    const [heightBuffer, geometryBuffer] = await Promise.all([readGzip(manifest.terrain.url, signal), readGzip(manifest.geometry.url, signal)])
    if (this.disposed || signal.aborted) return
    this.heights = manifest.terrain.componentType === 'uint16-le'
      ? Float32Array.from(new Uint16Array(heightBuffer), value => value * manifest.terrain.heightScale! + manifest.terrain.heightOffset!)
      : new Float32Array(heightBuffer)
    if (this.heights.length !== manifest.terrain.width * manifest.terrain.height) {
      throw new Error('地形高度数据长度异常')
    }
    const t = manifest.terrain
    // Use a coarse display mesh while retaining the full 2m grid for sampling.
    const stride = 2, cols = Math.ceil((t.width - 1) / stride), rows = Math.ceil((t.height - 1) / stride)
    const geometry = new THREE.PlaneGeometry((t.width - 1) * t.step, (t.height - 1) * t.step, cols, rows)
    geometry.rotateX(-Math.PI / 2)
    const positions = geometry.getAttribute('position')
    const colors = new Float32Array(positions.count * 3), color = new THREE.Color()
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i), y = this.sampleHeight(x, z)
      positions.setY(i, y)
      const fraction = (y - t.minHeight) / Math.max(1, t.maxHeight - t.minHeight)
      color.setHSL(0.33 - fraction * .26, .35, .28 + fraction * .32)
      color.toArray(colors, i * 3)
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.computeVertexNormals()
    const ground = new THREE.MeshStandardMaterial({ color: '#aea894', roughness: .96, metalness: 0, side: THREE.DoubleSide })
    const terrain = new THREE.Mesh(geometry, ground)
    terrain.name = '堑壕战真实地形'; terrain.receiveShadow = true
    this.terrainMesh = terrain
    this.baseTerrainGeometry = geometry
    this.baseTerrainIndices = new Uint32Array(geometry.index!.array)
    this.root.add(terrain); this.pickable.push(terrain); this.materials.push(ground)
    const materialMap = new Map<string | number, THREE.MeshStandardMaterial>()
    manifest.materials.forEach(item => {
      let c: THREE.Color
      if (Array.isArray(item.color)) c = new THREE.Color().setRGB(item.color[0], item.color[1], item.color[2], THREE.SRGBColorSpace)
      else c = new THREE.Color(item.color)
      const material = new THREE.MeshStandardMaterial({ color: c, roughness: item.roughness ?? .9, metalness: item.metalness ?? 0 })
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
      this.renderStats.instances += mesh.instances.count
      this.renderStats.triangles += mesh.indices.count / 3 * mesh.instances.count
      if (mesh.instances.count < 32 && !detailIds.has(mesh.id)) {
        const transforms = new Float32Array(geometryBuffer, mesh.instances.byteOffset, mesh.instances.count * 16)
        for (let placement = 0; placement < mesh.instances.count; placement++) {
          const offset = placement * 16
          const key = `${mesh.material}:${Math.floor(transforms[offset + 12] / 256)}:${Math.floor(transforms[offset + 14] / 256)}`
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
      g.setIndex(new THREE.BufferAttribute(indexes, 1))
      this.setSourceAttributes(g, mesh, geometryBuffer)
      g.computeBoundingSphere()
      const material = materialMap.get(mesh.material) ?? this.materials[1] ?? ground
      const instances = new THREE.InstancedMesh(g, material, mesh.instances.count)
      const matrices = new Float32Array(geometryBuffer, mesh.instances.byteOffset, mesh.instances.count * 16)
      instances.instanceMatrix.array.set(matrices)
      instances.instanceMatrix.needsUpdate = true
      instances.name = mesh.name
      instances.castShadow = false
      instances.receiveShadow = false
      instances.computeBoundingSphere()
      this.root.add(instances)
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
      const sourceUv = new Float32Array(batch.vertices * 2), sourceTile = new Uint8Array(batch.vertices)
      let vertexOffset = 0, indexOffset = 0
      for (let part = 0; part < batch.meshes.length; part++) {
        const mesh = batch.meshes[part]
        const sourcePositions = positionsOf(mesh)
        const sourceNormals = new Int8Array(geometryBuffer, mesh.normals.byteOffset, mesh.normals.count * 3)
        const sourceIndices = mesh.indices.componentType === 'uint32' ? new Uint32Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count) : new Uint16Array(geometryBuffer, mesh.indices.byteOffset, mesh.indices.count)
        const uv = this.decodeUv(mesh, geometryBuffer)
        if (uv) sourceUv.set(uv, vertexOffset * 2)
        if (mesh.tiles) sourceTile.set(new Uint8Array(geometryBuffer, mesh.tiles.byteOffset, mesh.tiles.count), vertexOffset)
        matrix.fromArray(new Float32Array(geometryBuffer, mesh.instances.byteOffset + batch.placements[part] * 64, 16))
        normalMatrix.getNormalMatrix(matrix)
        for (let i = 0; i < mesh.positions.count; i++) {
          vertex.fromArray(sourcePositions, i * 3).applyMatrix4(matrix).toArray(positions, (vertexOffset + i) * 3)
          normal.fromArray(sourceNormals, i * 3).applyMatrix3(normalMatrix).normalize()
          normals[(vertexOffset + i) * 3] = Math.round(normal.x * 127); normals[(vertexOffset + i) * 3 + 1] = Math.round(normal.y * 127); normals[(vertexOffset + i) * 3 + 2] = Math.round(normal.z * 127)
        }
        for (let i = 0; i < sourceIndices.length; i++) indices[indexOffset++] = sourceIndices[i] + vertexOffset
        vertexOffset += mesh.positions.count
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3)); geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true)); geometry.setIndex(new THREE.BufferAttribute(indices, 1))
      geometry.setAttribute('sourceUv', new THREE.BufferAttribute(sourceUv, 2)); geometry.setAttribute('sourceTile', new THREE.BufferAttribute(sourceTile, 1))
      geometry.computeBoundingSphere()
      const combined = new THREE.Mesh(geometry, batch.material); combined.name = `trench-batch:${key}`
      combined.userData.placements = batch.meshes.length
      combined.matrixAutoUpdate = false; this.root.add(combined)
      if (this.root.children.length % 12 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
    this.renderStats.batches = this.root.children.length - 1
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
    onProgress('地图就绪', 1)
    this.loaded = true
  }

  private decodeUv(mesh: MeshGeometry, buffer: ArrayBuffer): Float32Array | null {
    const uv = mesh.uvs
    return uv ? Float32Array.from(new Uint16Array(buffer, uv.byteOffset, uv.count * 2), (value, index) => value * uv.scale![index % 2] + uv.min![index % 2]) : null
  }

  private setSourceAttributes(geometry: THREE.BufferGeometry, mesh: MeshGeometry, buffer: ArrayBuffer): void {
    const uv = this.decodeUv(mesh, buffer)
    if (uv) geometry.setAttribute('sourceUv', new THREE.BufferAttribute(uv, 2))
    if (mesh.tiles) geometry.setAttribute('sourceTile', new THREE.BufferAttribute(new Uint8Array(buffer, mesh.tiles.byteOffset, mesh.tiles.count), 1))
  }

  /** Called by the existing demand-render loop; no timer or second animation loop. */
  update(camera: THREE.Camera, sharp: boolean, invalidate: () => void, closeup?: {enabled: boolean;smallTextures: boolean;budget: CloseupBudget;firstPerson?: boolean}): void {
    if (!this.loaded || this.disposed) return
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
    let triangles = Number(this.manifest!.stats.trianglesInstanced), fineModels = 0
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
      })
      void this.closeups.load(this.manifest!.geometry.closeupUrl,closeup!.smallTextures)
    }
    this.closeups?.update(camera,enhance,closeup?.budget??{instances:0,triangles:0,distance:0})
    if (closeup?.firstPerson && !this.instanceCuller) this.instanceCuller=new TrenchInstanceCuller(this.root,this.sourceObjects)
    this.instanceCuller?.update(camera,Boolean(closeup?.firstPerson))
  }

  /** Share one pending/completed load per scene; cancellation never mutates a disposed scene. */
  refine(invalidate: () => void = () => {}): Promise<void> {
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
    if (mode === this.mode) return
    this.mode = mode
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
    this.instanceCuller?.dispose();this.instanceCuller=null
    this.closeups?.dispose();this.closeups=null;this.sourceObjects.clear()
    const geometries = new Set<THREE.BufferGeometry>()
    this.root.traverse(object => { if (object instanceof THREE.Mesh) geometries.add(object.geometry) })
    if (this.baseTerrainGeometry) geometries.add(this.baseTerrainGeometry)
    if (this.fineTerrainGeometry) geometries.add(this.fineTerrainGeometry)
    this.detailObjects.forEach(item => { geometries.add(item.base); if (item.fine) geometries.add(item.fine) })
    geometries.forEach(geometry => geometry.dispose())
    this.detailObjects.clear()
    this.materials.forEach(material => material.dispose())
    this.textures.forEach(texture => texture.dispose())
    this.materials.length = 0; this.textures.length = 0; this.pickable.length = 0
    this.heights = null; this.manifest = null; this.terrainMesh = null
    this.baseTerrainGeometry = null; this.fineTerrainGeometry = null
    this.baseTerrainIndices = null; this.fineTerrainMesh = null; this.fineTerrainCenter = null
    this.groundTexture = null; this.detailGroundTexture = null
    this.root.clear()
  }
}
