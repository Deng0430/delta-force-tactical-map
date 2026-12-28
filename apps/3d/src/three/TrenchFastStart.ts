import * as THREE from 'three'
import type { SourceGeometry, SourceLod, SourceRange } from './SourceStreaming'
import { readSceneJson } from './TrenchSceneAssets'

type PackedGeometry = Omit<SourceGeometry, 'url'>
export interface StartupMesh {
  id: string
  display: Omit<SourceLod, 'url'>
  collision: { positions: SourceRange; indices: SourceRange }
  sphere: [number, number, number, number]
  uvSpan: number
  instances: SourceRange[]
}
interface PackedChunk { url: string; rawBytes: number; fileBytes: number }
export interface StartupChunk extends PackedChunk { meshes: StartupMesh[] }
interface OverviewPart extends Omit<PackedGeometry, 'id' | 'groups'> { material: string }
export interface OverviewChunk extends PackedChunk { keys: string[]; parts: OverviewPart[]; triangles: number }
export interface TrenchFastStartPlan {
  version: 1
  sourceManifestSha256: string
  streamingManifestSha256: string
  startup: StartupChunk[]
  overview: OverviewChunk[]
}

export async function loadFastStartPlan(url: string, sourceSha: string, streamSha: string,
  signal: AbortSignal): Promise<TrenchFastStartPlan> {
  if (!/^fast-start\/[a-f0-9]{20}\/manifest\.json$/.test(url)) throw new Error('3D 快速加载清单路径异常')
  const plan = await readSceneJson<TrenchFastStartPlan>(url, signal)
  if (plan.version !== 1 || plan.sourceManifestSha256 !== sourceSha || plan.streamingManifestSha256 !== streamSha)
    throw new Error('3D 快速加载资源与场景版本不一致')
  const directory = url.slice(0, -'manifest.json'.length)
  const valid = (chunk: PackedChunk, kind: string) => chunk.url.startsWith(directory) &&
    new RegExp('^' + kind + '-[a-f0-9]{24}\\.json$').test(chunk.url.slice(directory.length)) &&
    Number.isSafeInteger(chunk.rawBytes) && chunk.rawBytes > 0 && chunk.rawBytes <= 16 * 1024**2 &&
    Number.isSafeInteger(chunk.fileBytes) && chunk.fileBytes > 0 && chunk.fileBytes <= Math.ceil(chunk.rawBytes * 4/3) + 16*1024
  if (!Array.isArray(plan.startup) || !plan.startup.length || plan.startup.length > 64 ||
      !Array.isArray(plan.overview) || plan.overview.length > 64 ||
      plan.startup.some(chunk => !valid(chunk, 'base') || !Array.isArray(chunk.meshes) || !chunk.meshes.length) ||
      plan.overview.some(chunk => !valid(chunk, 'overview') || !Array.isArray(chunk.keys) || !Array.isArray(chunk.parts)) ||
      plan.startup.reduce((n, c) => n + c.rawBytes, 0) > 128 * 1024**2 ||
      plan.overview.reduce((n, c) => n + c.rawBytes, 0) > 16 * 1024**2)
    throw new Error('3D 分阶段资源超过加载预算或格式无效')
  return plan
}

export type TrenchBufferRead = (url: string, signal?: AbortSignal) => Promise<ArrayBuffer>

/** Conservative far batching: same exact native-only singleton geometry and
 * materials, with no merging of translucent draws or collision objects. */
export class TrenchOverview {
  private readonly pages: { chunk: OverviewChunk; group?: THREE.Group; failed?: boolean }[]
  private readonly group = new THREE.Group()
  private pending = false
  private active = false
  private disposed = false
  private readonly keys = new Set<string>()
  revision = 0
  drawCalls = 0
  triangles = 0
  geometryBytes = 0

  constructor(root: THREE.Group, chunks: OverviewChunk[], private readonly materials: ReadonlyMap<string, THREE.MeshStandardMaterial>,
    private readonly read: TrenchBufferRead, private readonly signal: AbortSignal) {
    this.pages = chunks.map(chunk => ({ chunk }))
    this.group.name = 'trench-overview-static'
    root.add(this.group)
  }

  covers(key: string): boolean { return this.keys.has(key) }

  update(camera: THREE.Camera, scale: number, enabled: boolean, invalidate: () => void): void {
    // At normal tactical/eye level use the instance-level frustum or LOD
    // selection. Only the far panorama benefits from these static groups.
    const active = enabled && camera.position.y / Math.max(scale, .01) >= (this.active ? 700 : 820)
    if (active !== this.active) {
      this.active = active; this.revision++
      if (!active) {
        this.keys.clear(); this.drawCalls = this.triangles = this.geometryBytes = 0
        for (const page of this.pages) if (page.group?.visible) {
          page.group.visible = false
          page.group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
        }
      }
    }
    if (!this.active || this.disposed || this.signal.aborted) return
    // At most one new cell is attached in one frame. The old rendering owns
    // each cell until its merged geometry and every material are ready.
    for (const { chunk, group } of this.pages) if (group && !group.visible) {
      group.visible = true
      for (const key of chunk.keys) this.keys.add(key)
      this.drawCalls += chunk.parts.length; this.triangles += chunk.triangles; this.geometryBytes += chunk.rawBytes
      this.revision++
      if (this.pages.some(page => page.group && !page.group.visible)) invalidate()
      break
    }
    if (this.pending) return
    const next = this.pages.find(page => !page.group && !page.failed)
    if (!next) return
    this.pending = true
    void this.read(next.chunk.url, this.signal).then(buffer => {
      if (this.disposed || this.signal.aborted) return
      if (buffer.byteLength !== next.chunk.rawBytes) throw new Error('远景合批模型长度异常')
      const group = new THREE.Group(); group.visible = false
      try {
        for (const p of next.chunk.parts) {
          const material = this.materials.get(p.material)
          if (!material || material.userData.sourceTransparent) throw new Error('远景材质绑定异常')
          const geometry = new THREE.BufferGeometry(), mesh = new THREE.Mesh(geometry, material)
          mesh.name = 'trench-overview:' + p.material; group.add(mesh)
          geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buffer, p.positions.byteOffset, p.positions.count*3), 3))
          geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(buffer, p.normals.byteOffset, p.normals.count*3), 3))
          geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(buffer, p.uvs.byteOffset, p.uvs.count*2), 2))
          geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(buffer, p.indices.byteOffset, p.indices.count), 1))
          geometry.computeBoundingSphere()
        }
        next.group = group; this.group.add(group)
      } catch (error) {
        group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
        throw error
      }
    }).catch(error => {
      next.failed = true
      if (!this.disposed && !this.signal.aborted) console.warn('无法加载远景合批，保留原模型', error)
    }).finally(() => { this.pending = false; if (!this.disposed && this.active) invalidate() })
  }

  dispose(): void {
    this.disposed = true; this.keys.clear()
    this.group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    this.group.removeFromParent(); this.group.clear()
    this.pages.length = 0
  }
}
