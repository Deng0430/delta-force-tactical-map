import * as THREE from 'three'
import { applySourceAtlas } from './TrenchMaterials'
import type { SourceAtlas } from './TrenchMaterials'
import { applySurfaceDetail, SurfaceDetail } from './SurfaceDetail'
import { TRENCH_SCENE_URL as ROOT, readSceneJson } from './TrenchSceneAssets'

interface Range { byteOffset: number; count: number; componentType?: string; min?: number[]; scale?: number[] }
interface CloseMesh { id: string | number; name: string; material: string | number; positions: Range; normals: Range; indices: Range; uvs: Range; tiles: Range }
interface CloseManifest { url: string; atlas: SourceAtlas; meshes: CloseMesh[] }
interface Entry {
  base: THREE.InstancedMesh; fine: THREE.InstancedMesh; original: Float32Array; centers: Float32Array
  radius: number; triangles: number; selected: Set<number>; capacity: number
  bounds: THREE.Sphere
}
export interface CloseupBudget { instances: number; triangles: number; distance: number }
const CATEGORY=['stone','concrete','sandbag','wood','metal','soil','fabric','roof']

/** A small moving selection replaces base instances; never draws both LODs.
 * Shared original matrices are restored on leaving the area or disabling detail. */
export class TrenchCloseups {
  readonly group=new THREE.Group()
  readonly stats={instances:0,triangles:0,ready:false}
  private entries: Entry[]=[]
  private materials: THREE.MeshStandardMaterial[]=[]
  private textures: THREE.Texture[]=[]
  private bitmaps: ImageBitmap[]=[]
  private detail=new SurfaceDetail()
  private pending: Promise<void> | null=null
  private disposed=false
  private lastSignature=''
  private lastCamera=''
  private matrix=new THREE.Matrix4()
  private zero=new THREE.Matrix4().makeScale(0,0,0)
  private frustum=new THREE.Frustum()
  private sphere=new THREE.Sphere()

  constructor(private root: THREE.Group,private bases: Map<string | number,THREE.InstancedMesh>,
    private materialSpecs: {id: string | number; color: string | number | number[]; roughness: number; metalness: number}[],
    private signal: AbortSignal,private read: (url: string,signal?: AbortSignal)=>Promise<ArrayBuffer>,
    private invalidate: ()=>void,private readyTexture: (texture: THREE.DataTexture)=>void,
    private readyGeometry?: (id: string | number, geometry: THREE.BufferGeometry) => void) {
    this.group.name='nearby-source-detail';root.add(this.group)
  }

  load(url: string,smallTextures: boolean): Promise<void> {
    if (this.pending) return this.pending
    this.pending=this.prepare(url,smallTextures).catch(error=>{
      if (!this.disposed && !this.signal.aborted) console.warn('近景增强暂不可用，保留基础模型',error)
      this.restore();this.clearResources()
    })
    return this.pending
  }

  private async prepare(url: string,smallTextures: boolean): Promise<void> {
    const manifest=await readSceneJson<CloseManifest>(url,this.signal)
    const buffer=await this.read(manifest.url,this.signal)
    if (this.disposed || this.signal.aborted) return
    // Load/decode one texture at a time, keeping the initial upload burst bounded.
    for (const name of [manifest.atlas.colorUrl,manifest.atlas.normalUrl]) {
      const texture=await new THREE.TextureLoader().loadAsync(ROOT+name)
      if (this.disposed || this.signal.aborted) { texture.dispose();return }
      this.textures.push(texture)
      const image=texture.image as HTMLImageElement | undefined
      if (smallTextures && image?.width && typeof createImageBitmap==='function') {
        // ImageBitmap ignores Texture.flipY; request its orientation explicitly.
        const oriented=await createImageBitmap(image,{resizeWidth:Math.round(image.width/2),resizeHeight:Math.round(image.height/2),resizeQuality:'high',imageOrientation:'flipY',colorSpaceConversion:'none'})
        if (this.disposed || this.signal.aborted) { oriented.close();return }
        texture.image=oriented;texture.flipY=false;this.bitmaps.push(oriented)
      }
      texture.anisotropy=smallTextures?2:4;texture.needsUpdate=true
    }
    this.textures[0].colorSpace=THREE.SRGBColorSpace
    const atlas=smallTextures && this.bitmaps.length===2 ? {...manifest.atlas,inner:manifest.atlas.inner/2,gutter:manifest.atlas.gutter/2,cell:manifest.atlas.cell/2,size:manifest.atlas.size/2} : manifest.atlas
    const pixels=new Uint8Array(atlas.grid*atlas.grid*4)
    for (let i=0;i<atlas.grid*atlas.grid;i++) {
      const dest=((atlas.grid-1-Math.floor(i/atlas.grid))*atlas.grid+i%atlas.grid)*4
      pixels.set(atlas.averageColors.slice(i*3,i*3+3),dest);pixels[dest+3]=255
    }
    const average=new THREE.DataTexture(pixels,atlas.grid,atlas.grid,THREE.RGBAFormat)
    average.colorSpace=THREE.SRGBColorSpace;average.minFilter=THREE.NearestFilter;average.magFilter=THREE.NearestFilter;average.needsUpdate=true
    this.textures.push(average)
    const map=new Map<string | number,THREE.MeshStandardMaterial>()
    for (const spec of this.materialSpecs) {
      const color=Array.isArray(spec.color)?new THREE.Color().fromArray(spec.color):new THREE.Color(spec.color)
      const material=new THREE.MeshStandardMaterial({color,roughness:spec.roughness,metalness:spec.metalness,
        side:['concrete','wood','metal','roof','fabric','sandbag'].includes(String(spec.id))?THREE.DoubleSide:THREE.FrontSide})
      applySourceAtlas(material,atlas,this.textures[0],this.textures[1],average)
      this.materials.push(material);map.set(spec.id,material)
    }
    const point=new THREE.Vector3(),scale=new THREE.Vector3()
    for (const mesh of manifest.meshes) {
      if (this.disposed || this.signal.aborted) return
      const base=this.bases.get(mesh.id),material=map.get(mesh.material)
      if (!base || !material) continue
      const geometry=new THREE.BufferGeometry()
      const decode=(range: Range,width: number)=>Float32Array.from(new Uint16Array(buffer,range.byteOffset,range.count*width),(v,i)=>v*range.scale![i%width]+range.min![i%width])
      geometry.setAttribute('position',new THREE.BufferAttribute(decode(mesh.positions,3),3))
      geometry.setAttribute('normal',new THREE.BufferAttribute(new Int8Array(buffer,mesh.normals.byteOffset,mesh.normals.count*3),3,true))
      geometry.setAttribute('sourceUv',new THREE.BufferAttribute(decode(mesh.uvs,2),2))
      geometry.setAttribute('sourceTile',new THREE.BufferAttribute(new Uint8Array(buffer,mesh.tiles.byteOffset,mesh.tiles.count),1))
      geometry.setIndex(new THREE.BufferAttribute(mesh.indices.componentType==='uint32'?new Uint32Array(buffer,mesh.indices.byteOffset,mesh.indices.count):new Uint16Array(buffer,mesh.indices.byteOffset,mesh.indices.count),1))
      geometry.computeBoundingSphere()
      this.readyGeometry?.(mesh.id,geometry)
      const capacity=Math.min(64,base.count),fine=new THREE.InstancedMesh(geometry,material,capacity)
      fine.instanceMatrix.setUsage(THREE.DynamicDrawUsage);fine.count=0;fine.name='closeup:'+mesh.name;fine.frustumCulled=false;fine.visible=false
      fine.raycast=()=>{};this.group.add(fine)
      const original=(base.instanceMatrix.array as Float32Array).slice(),centers=new Float32Array(base.count*4)
      const bounds=base.boundingSphere?.clone()??new THREE.Sphere()
      for (let i=0;i<base.count;i++) {
        this.matrix.fromArray(original,i*16);point.copy(geometry.boundingSphere!.center).applyMatrix4(this.matrix)
        scale.setFromMatrixScale(this.matrix)
        centers.set([point.x,point.y,point.z,geometry.boundingSphere!.radius*Math.max(scale.x,scale.y,scale.z)],i*4)
        this.sphere.center.copy(point);this.sphere.radius=centers[i*4+3];bounds.union(this.sphere)
      }
      this.entries.push({base,fine,original,centers,radius:geometry.boundingSphere!.radius,triangles:mesh.indices.count/3,selected:new Set(),capacity,bounds})
      await new Promise<void>(resolve=>setTimeout(resolve,0))
    }
    if (this.disposed || this.signal.aborted) return
    this.stats.ready=true;this.invalidate()
    void this.detail.load().then(texture=>{
      if (!texture || this.disposed || this.signal.aborted) return
      this.materialSpecs.forEach((spec,index)=>applySurfaceDetail(this.materials[index],texture,Math.max(0,CATEGORY.indexOf(String(spec.id)))))
      this.readyTexture(texture);this.invalidate()
    })
  }

  update(camera: THREE.Camera,enabled: boolean,budget: CloseupBudget): void {
    if (!this.stats.ready || this.disposed) return
    // Native legacy LOD changes may recompute bounds while some matrices are
    // hidden. Keep the complete original-instance envelope for later restores.
    for (const entry of this.entries) {
      if (entry.base.boundingSphere) entry.base.boundingSphere.copy(entry.bounds)
      else entry.base.boundingSphere=entry.bounds.clone()
    }
    if (!enabled) { this.restore();this.group.visible=false;this.lastCamera='';return }
    this.group.visible=true
    camera.updateMatrixWorld()
    const key=[...camera.matrixWorld.elements,camera.projectionMatrix.elements[0],camera.projectionMatrix.elements[5],this.root.scale.y,budget.instances,budget.triangles,budget.distance].join(',')
    if (key===this.lastCamera) return
    this.lastCamera=key
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const candidates: {entry: Entry;index: number;distance: number}[]=[],exaggeration=this.root.scale.y
    for (const entry of this.entries) for (let i=0;i<entry.centers.length/4;i++) {
      const p=i*4,r=entry.centers[p+3]*Math.max(1,exaggeration)
      this.sphere.center.set(entry.centers[p],entry.centers[p+1]*exaggeration,entry.centers[p+2]);this.sphere.radius=r
      const squared=camera.position.distanceToSquared(this.sphere.center)
      if (squared>(budget.distance+r+12)**2) continue
      const distance=Math.max(0,Math.sqrt(squared)-r)
      // Modest hysteresis keeps model transitions stable while walking.
      if (distance>budget.distance+(entry.selected.has(i)?12:0) || !this.frustum.intersectsSphere(this.sphere)) continue
      candidates.push({entry,index:i,distance:distance-(entry.selected.has(i)?5:0)})
    }
    candidates.sort((a,b)=>a.distance-b.distance)
    const chosen=new Map<Entry,number[]>();let count=0,triangles=0
    for (const item of candidates) {
      if (count>=budget.instances) break
      const list=chosen.get(item.entry)??[]
      if (list.length>=item.entry.capacity || triangles+item.entry.triangles>budget.triangles) continue
      list.push(item.index);chosen.set(item.entry,list);count++;triangles+=item.entry.triangles
    }
    const signature=this.entries.map(entry=>(chosen.get(entry)??[]).join(',')).join('|')
    if (signature===this.lastSignature) return
    this.lastSignature=signature
    for (const entry of this.entries) {
      const list=chosen.get(entry)??[],next=new Set(list);let changed=false
      for (const index of entry.selected) if (!next.has(index)) { this.matrix.fromArray(entry.original,index*16);entry.base.setMatrixAt(index,this.matrix);changed=true }
      for (const index of next) if (!entry.selected.has(index)) { entry.base.setMatrixAt(index,this.zero);changed=true }
      if (changed) entry.base.instanceMatrix.needsUpdate=true
      list.forEach((index,i)=>{ this.matrix.fromArray(entry.original,index*16);entry.fine.setMatrixAt(i,this.matrix) })
      entry.fine.count=list.length;entry.fine.visible=list.length>0
      if (list.length) entry.fine.instanceMatrix.needsUpdate=true
      entry.selected=next
    }
    this.stats.instances=count;this.stats.triangles=triangles
  }

  restore(): void {
    for (const entry of this.entries) {
      for (const index of entry.selected) { this.matrix.fromArray(entry.original,index*16);entry.base.setMatrixAt(index,this.matrix) }
      if (entry.selected.size) entry.base.instanceMatrix.needsUpdate=true
      entry.selected.clear();entry.fine.count=0;entry.fine.visible=false
    }
    this.stats.instances=0;this.stats.triangles=0;this.lastSignature='';this.lastCamera=''
  }
  private clearResources(): void {
    this.entries.forEach(entry=>{ entry.fine.geometry.dispose();entry.fine.dispose() });this.entries=[];this.group.clear()
    this.materials.forEach(material=>material.dispose());this.materials=[]
    this.textures.forEach(texture=>texture.dispose());this.textures=[]
    this.bitmaps.forEach(bitmap=>bitmap.close());this.bitmaps=[];this.stats.ready=false
  }
  dispose(): void { this.disposed=true;this.restore();this.detail.dispose();this.clearResources();this.root.remove(this.group) }
}
