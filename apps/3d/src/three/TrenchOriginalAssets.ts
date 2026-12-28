import * as THREE from 'three'
import type { StaticSceneCollider } from './StaticSceneCollider'
import { SourceTextureResidency } from './SourceTextureResidency'
import type { SourceImage, TextureDemand } from './SourceTextureResidency'
import { INITIAL_SOURCE_BUDGET } from './AdaptiveQuality'
import type { SourceSceneBudget } from './AdaptiveQuality'
import { SceneBudgetError } from './SourceStreaming'
import type { SourceGeometry, SourceLod, SourceMaterial, SourceStreamingManifest } from './SourceStreaming'
import type { TrenchColorBootstrap } from './TrenchColorBootstrap'
import { TrenchOverview } from './TrenchFastStart'
import type { TrenchBufferRead, TrenchFastStartPlan } from './TrenchFastStart'

interface OriginalMesh extends SourceGeometry {
  name:string;asset:string;placements:{materials:string[];instances:{byteOffset:number;count:number}}[]
}
export interface OriginalManifest {
  version:number;profile:string;meshes:OriginalMesh[];materials:SourceMaterial[];textures:Record<string,SourceImage>
  terrain:{url:string;componentType:string;width:number;height:number;step:number;minX:number;minZ:number;minHeight:number;maxHeight:number;textureUrl:string}
  stats:{instances:number;trianglesInstanced:number};unresolved?:unknown[]
}
interface Level {
  id:string;geometry:THREE.BufferGeometry;triangles:number;bytes:number
  materials:THREE.MeshStandardMaterial[];albedo:Set<string>;textures:{id:string;density:number;color:boolean;colorId?:string}[]
  deferred?: DeferredModel
}
interface DeferredModel {
  record: SourceGeometry
  geometry: THREE.BufferGeometry
  reflected?: THREE.BufferGeometry
  bytes: number
  ready: boolean
}
interface Batch {
  key:string;name:string;asset:string;matrices:Float32Array;centers:Float32Array;levels:Level[]
  prior:Uint8Array;shown:Uint8Array;waitingFor:Uint8Array;waitUntil:Float64Array;objects:Map<number,THREE.InstancedMesh>
}
interface Visible {batch:Batch;index:number;pixels:number;desired:number;level:number;score:number;merged?:boolean}
interface Cell {bounds:THREE.Box3;items:{batch:Batch;index:number}[]}
type ViewGroups=Map<Batch,Map<number,number[]>>
const NOT_SHOWN=255
const NO_DEMANDS=new Map<string,TextureDemand>()
const DETAIL_CACHE_BYTES=80*1024**2
const sameIndices=(a:readonly number[]|undefined,b:readonly number[])=>a?.length===b.length&&b.every((value,i)=>value===a[i])

/** Full source collision/placements remain immutable. Display LOD varies per
 * instance, with source-material validation and bounded shared GPU residency. */
export class TrenchOriginalAssets {
  readonly materials:THREE.MeshStandardMaterial[]=[]
  readonly stats={instances:0,triangles:0,batches:0,visibleInstances:0,visibleTriangles:0,minimumTriangles:0,geometryBytes:0,lodInstances:0,matricesWritten:0,pendingLods:0,startupModelBytes:0,detailCacheBytes:0,pendingDetailPacks:0,overviewCalls:0,overviewGeometryBytes:0}
  private pool:SourceTextureResidency|null=null
  private batches:Batch[]=[]
  private cells:Cell[]=[]
  private materialMap=new Map<string,THREE.MeshStandardMaterial>()
  private materialInfo=new Map<string,SourceMaterial>()
  private geometries=new Set<THREE.BufferGeometry>()
  private gpu=new Map<THREE.BufferGeometry,{bytes:number;touched:number}>()
  private signature=''
  private mode='material'
  private disposed=false
  private frustum=new THREE.Frustum()
  private matrix=new THREE.Matrix4()
  private box=new THREE.Box3()
  private sphere=new THREE.Sphere()
  private point=new THREE.Vector3()
  private scale=new THREE.Vector3()
  private view:Visible[]=[]
  private planGeometry=new Set<THREE.BufferGeometry>()
  private planBytes=0
  private planTriangles=0
  private demands=new Map<string,TextureDemand>()
  private displayed:ViewGroups=new Map()
  private matrixLists=new WeakMap<THREE.InstancedMesh,readonly number[]>()
  private usedGeometry=new Set<THREE.BufferGeometry>()
  private gpuBytes=0
  private geometryPending=false
  private detailWake=Infinity
  private seenAlbedo=0
  private timer:ReturnType<typeof setTimeout>|undefined
  private overview: TrenchOverview | undefined
  private detailRead: TrenchBufferRead | undefined
  private signal: AbortSignal | undefined
  private detailRequests = new Map<DeferredModel, number>()
  private detailCache = new Set<DeferredModel>()
  private detailFailures = new Set<string>()

  constructor(private root:THREE.Group,private collision:StaticSceneCollider){}
  get textures():THREE.Texture[]{return this.pool?.textures??[]}
  get textureStats(){return this.pool?.stats??null}
  get texturePool(){return this.pool}

  private geometry(mesh:Omit<SourceGeometry,'url'>,buffer:ArrayBuffer,into?:THREE.BufferGeometry):THREE.BufferGeometry {
    const positions=new Float32Array(buffer,mesh.positions.byteOffset,mesh.positions.count*3)
    const normals=new Float32Array(buffer,mesh.normals.byteOffset,mesh.normals.count*3)
    const uv=new Float32Array(buffer,mesh.uvs.byteOffset,mesh.uvs.count*2)
    let indices=new Uint32Array(buffer,mesh.indices.byteOffset,mesh.indices.count)
    if(positions.length!==normals.length||uv.length/2!==positions.length/3)throw new Error('源模型属性长度不一致')
    const geometry=into??new THREE.BufferGeometry()
    if(into)indices=indices.slice()
    geometry.setAttribute('position',new THREE.BufferAttribute(into?positions.slice():positions,3))
    geometry.setAttribute('normal',new THREE.BufferAttribute(into?normals.slice():normals,3))
    geometry.setAttribute('uv',new THREE.BufferAttribute(into?uv.slice():uv,2));geometry.setIndex(new THREE.BufferAttribute(indices,1))
    geometry.clearGroups()
    mesh.groups.forEach(g=>geometry.addGroup(g.start,g.count,g.slot));geometry.computeBoundingSphere();this.geometries.add(geometry)
    return geometry
  }

  private reflected(geometry:THREE.BufferGeometry,into=new THREE.BufferGeometry()):THREE.BufferGeometry {
    for(const [key,attribute] of Object.entries(geometry.attributes)){
      const a=attribute as THREE.BufferAttribute
      into.setAttribute(key,new THREE.BufferAttribute(a.array,a.itemSize,a.normalized))
    }
    const idx=(geometry.index!.array as Uint32Array).slice()
    for(let i=0;i<idx.length;i+=3){const swap=idx[i+1];idx[i+1]=idx[i+2];idx[i+2]=swap}
    into.setIndex(new THREE.BufferAttribute(idx,1));into.clearGroups()
    geometry.groups.forEach(g=>into.addGroup(g.start,g.count,g.materialIndex));into.boundingSphere=geometry.boundingSphere?.clone()??null
    this.geometries.add(into)
    return into
  }

  private geometryBytes(g:Omit<SourceGeometry,'url'>):number{
    return (g.positions.count*3+g.normals.count*3+g.uvs.count*2+g.indices.count)*4
  }

  private level(id:string,geometry:THREE.BufferGeometry,bindings:(number|string)[],slots:string[],uvSpan:number,deferred?:DeferredModel):Level {
    const bytes=deferred?this.geometryBytes(deferred.record):Object.values(geometry.attributes).reduce((n,a)=>n+a.array.byteLength,0)+(geometry.index?.array.byteLength??0)
    const materialIds=bindings.map(binding=>typeof binding==='number'?slots[binding]:binding)
    const materials=materialIds.map(key=>this.materialMap.get(key))
    if(materials.some(material=>!material))throw new Error('LOD 源材质引用无效')
    const albedo=new Set<string>(),textures:Level['textures']=[]
    for(const key of new Set(materialIds)){
      const info=this.materialInfo.get(key)!
      const density=1/Math.max(.1,uvSpan*Math.max(.02,Math.abs(info.uvScaleOffset[0]),Math.abs(info.uvScaleOffset[1])))
      if(info.map){albedo.add(info.map);textures.push({id:info.map,density,color:true})}
      if(info.normalMap)textures.push({id:info.normalMap,density,color:false,colorId:info.map})
    }
    return {id,geometry,triangles:(deferred?.record.indices.count??geometry.index?.count??0)/3,bytes,materials:materials as THREE.MeshStandardMaterial[],albedo,textures,deferred}
  }

  async load(manifest:OriginalManifest,read:TrenchBufferRead,signal:AbortSignal,
    progress:(message:string,fraction:number)=>void,streaming?:SourceStreamingManifest,bootstrap?:TrenchColorBootstrap,
    fast?:TrenchFastStartPlan,readDetail:TrenchBufferRead=read):Promise<void>{
    if(this.disposed||signal.aborted){bootstrap?.dispose();return}
    if(manifest.version!==1||manifest.profile!=='source-fidelity')throw new Error('源精度场景格式不受支持')
    this.pool=new SourceTextureResidency({...manifest.textures,...streaming?.textures},signal,{fullBudgetBytes:INITIAL_SOURCE_BUDGET.fullBytes,previewBudgetBytes:INITIAL_SOURCE_BUDGET.previewBytes,bootstrap})
    for(const item of [...manifest.materials,...(streaming?.materials??[])]){
      if(this.materialMap.has(item.id))continue
      const material=new THREE.MeshStandardMaterial({color:new THREE.Color().setRGB(...item.baseColor.slice(0,3) as [number,number,number]),
        roughness:item.roughness,metalness:item.metalness,alphaTest:item.alphaTest,side:item.twoSided?THREE.DoubleSide:THREE.FrontSide,
        opacity:item.opacity??1,transparent:item.transparent??false,depthWrite:!item.transparent})
      material.name=item.asset;material.userData.sourceRestoration=item.restoration
      material.userData.sourceOpacity=item.opacity??1;material.userData.sourceTransparent=item.transparent??false
      this.materialMap.set(item.id,material);this.materialInfo.set(item.id,item);this.materials.push(material)
      for(const role of ['map','normalMap'] as const)if(item[role])this.pool.register(material,role,item[role]!,item.uvScaleOffset)
    }
    if(fast&&streaming){
      await this.loadStartup(manifest,streaming,fast,read,signal,progress)
      if(this.disposed||signal.aborted)return
      this.detailRead=readDetail;this.signal=signal
      this.overview=new TrenchOverview(this.root,fast.overview,this.materialMap,readDetail,signal)
      return
    }
    const lods=new Map<string,{record:SourceLod;geometry:THREE.BufferGeometry;reversed?:THREE.BufferGeometry}[]>()
    const chunks=new Map<string,{mesh:string;record:SourceLod}[]>()
    for(const [id,records] of Object.entries(streaming?.models??{}))for(const record of records){const entries=chunks.get(record.url)??[];entries.push({mesh:id,record});chunks.set(record.url,entries)}
    for(const [url,records] of chunks){
      const buffer=await read(url,signal);if(this.disposed||signal.aborted)return
      for(const item of records){const list=lods.get(item.mesh)??[];list.push({record:item.record,geometry:this.geometry(item.record,buffer)});lods.set(item.mesh,list)}
      await new Promise<void>(r=>setTimeout(r,0))
    }
    const nativeChunks=new Map<string,OriginalMesh[]>()
    for(const mesh of manifest.meshes){const list=nativeChunks.get(mesh.url)??[];list.push(mesh);nativeChunks.set(mesh.url,list)}
    let completed=0
    const cellMap=new Map<string,Cell>(),size=streaming?.cellSize??128
    for(const [url,meshes] of nativeChunks){
      const buffer=await read(url,signal);if(this.disposed||signal.aborted)return
      for(const mesh of meshes){
        const geometry=this.geometry(mesh,buffer),uv=geometry.getAttribute('uv').array
        let u0=Infinity,u1=-Infinity,v0=Infinity,v1=-Infinity
        for(let i=0;i<uv.length;i+=2){u0=Math.min(u0,uv[i]);u1=Math.max(u1,uv[i]);v0=Math.min(v0,uv[i+1]);v1=Math.max(v1,uv[i+1])}
        const uvSpan=Math.max(.02,Math.min(u1-u0,v1-v0));let reversed:THREE.BufferGeometry|undefined
        for(const [pindex,placement] of mesh.placements.entries()){
          const matrices=new Float32Array(buffer,placement.instances.byteOffset,placement.instances.count*16)
          const signs=[[],[]] as number[][]
          for(let i=0;i<placement.instances.count;i++)signs[this.matrix.fromArray(matrices,i*16).determinant()<0?1:0].push(i)
          for(const [sign,indices] of signs.entries()){
            if(!indices.length)continue
            if(sign&&!reversed)reversed=this.reflected(geometry)
            const full=sign?reversed!:geometry,transforms=new Float32Array(indices.length*16),centers=new Float32Array(indices.length*4)
            indices.forEach((index,i)=>transforms.set(matrices.subarray(index*16,index*16+16),i*16))
            this.collision.add(`original:${mesh.id}:${pindex}:${sign}`,geometry.getAttribute('position').array as Float32Array,geometry.index!.array as Uint32Array,transforms)
            const levels:Level[]=[]
            for(const item of lods.get(mesh.id)??[]){
              if(sign&&!item.reversed)item.reversed=this.reflected(item.geometry)
              levels.push(this.level(item.record.id+':'+sign,sign?item.reversed!:item.geometry,item.record.bindings,placement.materials,uvSpan))
            }
            levels.push(this.level(mesh.id+':native:'+sign,full,placement.materials.map((_,i)=>i),placement.materials,uvSpan));levels.sort((a,b)=>a.triangles-b.triangles)
            const batch:Batch={key:`${mesh.id}:${pindex}`,name:mesh.name,asset:mesh.asset,matrices:transforms,centers,levels,prior:new Uint8Array(indices.length),
              shown:new Uint8Array(indices.length).fill(NOT_SHOWN),waitingFor:new Uint8Array(indices.length).fill(NOT_SHOWN),waitUntil:new Float64Array(indices.length),objects:new Map()}
            for(let i=0;i<indices.length;i++){
              this.matrix.fromArray(transforms,i*16);this.point.copy(geometry.boundingSphere!.center).applyMatrix4(this.matrix);this.scale.setFromMatrixScale(this.matrix)
              const radius=geometry.boundingSphere!.radius*Math.max(this.scale.x,this.scale.y,this.scale.z)
              centers.set([this.point.x,this.point.y,this.point.z,radius],i*4)
              const key=`${Math.floor(this.point.x/size)}:${Math.floor(this.point.z/size)}`,cell=cellMap.get(key)??{bounds:new THREE.Box3(),items:[]}
              this.sphere.set(this.point,radius);cell.bounds.union(this.sphere.getBoundingBox(new THREE.Box3()));cell.items.push({batch,index:i});cellMap.set(key,cell)
            }
            this.batches.push(batch);this.stats.instances+=indices.length;this.stats.triangles+=full.index!.count/3*indices.length;this.stats.batches+=mesh.groups.length
          }
        }
      }
      completed+=meshes.length;progress(`恢复源模型与显示层级 ${completed} / ${manifest.meshes.length}`,.2+.65*completed/manifest.meshes.length)
      await new Promise<void>(r=>setTimeout(r,0))
    }
    this.cells=[...cellMap.values()];progress('源模型就绪，按视野分配显示预算',.95)
  }

  private async loadStartup(manifest:OriginalManifest, streaming:SourceStreamingManifest, fast:TrenchFastStartPlan,
    read:TrenchBufferRead, signal:AbortSignal, progress:(message:string,fraction:number)=>void):Promise<void>{
    const expected=new Map(manifest.meshes.map(mesh=>[mesh.id,mesh]))
    const cellMap=new Map<string,Cell>(),size=streaming.cellSize
    const covered=new Set<string>()
    for(const page of fast.overview)for(const key of page.keys){
      const split=key.lastIndexOf(':'), id=key.slice(0,split), source=expected.get(id)
      if(covered.has(key)||!source||streaming.models[id]?.length||source.placements[Number(key.slice(split+1))]?.instances.count!==1)
        throw new Error('远景合批实例与源地图不一致')
      covered.add(key)
    }
    let completed=0
    for(const chunk of fast.startup){
      const buffer=await read(chunk.url,signal)
      if(this.disposed||signal.aborted)return
      if(buffer.byteLength!==chunk.rawBytes)throw new Error('起始模型数据长度异常')
      this.stats.startupModelBytes+=chunk.fileBytes
      for(const seed of chunk.meshes){
        const mesh=expected.get(seed.id)
        if(!mesh||mesh.placements.length!==seed.instances.length||seed.collision.positions.count!==mesh.positions.count||
            seed.collision.indices.count!==mesh.indices.count||seed.sphere.length!==4||seed.sphere.some(x=>!Number.isFinite(x))||
            !Number.isFinite(seed.uvSpan)||seed.uvSpan<=0)throw new Error('起始模型与源地图实例不一致')
        expected.delete(seed.id)
        const variants=streaming.models[mesh.id]??[], verified=[...variants,mesh]
        const lowest=verified.reduce((a,b)=>b.indices.count<a.indices.count?b:a)
        if(seed.display.indices.count!==lowest.indices.count||!verified.some(candidate=>candidate.id===seed.display.id&&candidate.indices.count===lowest.indices.count))
          throw new Error('起始模型没有使用可验证的最低层级')
        const base=this.geometry(seed.display,buffer)
        const positions=new Float32Array(buffer,seed.collision.positions.byteOffset,seed.collision.positions.count*3)
        const indices=new Uint32Array(buffer,seed.collision.indices.byteOffset,seed.collision.indices.count)
        const center=new THREE.Vector3().fromArray(seed.sphere),radius=seed.sphere[3]
        const nativeBindings=Array.from({length:Math.max(...mesh.groups.map(g=>g.slot))+1},(_,i)=>i)
        const details=verified.filter(record=>record.id!==seed.display.id).map(record=>({record,geometry:new THREE.BufferGeometry(),
          bytes:this.geometryBytes(record),ready:false} as DeferredModel))
        for(const detail of details)this.geometries.add(detail.geometry)
        let reflectedBase:THREE.BufferGeometry|undefined
        for(const [pindex,placement] of mesh.placements.entries()){
          const range=seed.instances[pindex]
          if(range.count!==placement.instances.count)throw new Error('起始模型摆放数量异常')
          const matrices=new Float32Array(buffer,range.byteOffset,range.count*16),signs=[[],[]] as number[][]
          for(let i=0;i<range.count;i++)signs[this.matrix.fromArray(matrices,i*16).determinant()<0?1:0].push(i)
          for(const [sign,items] of signs.entries()){
            if(!items.length)continue
            const key=`${mesh.id}:${pindex}`, transforms=new Float32Array(items.length*16),centers=new Float32Array(items.length*4)
            items.forEach((index,i)=>transforms.set(matrices.subarray(index*16,index*16+16),i*16))
            this.collision.add(`original:${key}:${sign}`,positions,indices,transforms)
            if(sign&&!reflectedBase)reflectedBase=this.reflected(base)
            const levels=[this.level(seed.display.id+':'+sign,sign?reflectedBase!:base,seed.display.bindings,placement.materials,seed.uvSpan)]
            for(const detail of details){
              if(sign&&!detail.reflected){
                detail.reflected=new THREE.BufferGeometry();this.geometries.add(detail.reflected);detail.bytes+=detail.record.indices.count*4
              }
              const bindings='bindings' in detail.record ? (detail.record as SourceLod).bindings : nativeBindings
              levels.push(this.level(detail.record.id+':'+sign,sign?detail.reflected!:detail.geometry,bindings,placement.materials,seed.uvSpan,detail))
            }
            levels.sort((a,b)=>a.triangles-b.triangles)
            const batch:Batch={key,name:mesh.name,asset:mesh.asset,matrices:transforms,centers,levels,prior:new Uint8Array(items.length),
              shown:new Uint8Array(items.length).fill(NOT_SHOWN),waitingFor:new Uint8Array(items.length).fill(NOT_SHOWN),
              waitUntil:new Float64Array(items.length),objects:new Map()}
            for(let i=0;i<items.length;i++){
              this.matrix.fromArray(transforms,i*16);this.point.copy(center).applyMatrix4(this.matrix);this.scale.setFromMatrixScale(this.matrix)
              const r=radius*Math.max(this.scale.x,this.scale.y,this.scale.z)
              centers.set([this.point.x,this.point.y,this.point.z,r],i*4)
              const cellKey=`${Math.floor(this.point.x/size)}:${Math.floor(this.point.z/size)}`
              const cell=cellMap.get(cellKey)??{bounds:new THREE.Box3(),items:[]}
              this.sphere.set(this.point,r);cell.bounds.union(this.sphere.getBoundingBox(new THREE.Box3()));cell.items.push({batch,index:i});cellMap.set(cellKey,cell)
            }
            this.batches.push(batch);this.stats.instances+=items.length
            this.stats.triangles+=mesh.indices.count/3*items.length;this.stats.batches+=mesh.groups.length
          }
        }
        completed++
      }
      progress(`准备地图模型与通行数据 ${completed} / ${manifest.meshes.length}`,.2+.7*completed/manifest.meshes.length)
      await new Promise<void>(resolve=>setTimeout(resolve,0))
    }
    if(expected.size||this.stats.instances!==manifest.stats.instances)throw new Error('起始模型没有覆盖全部地图实例')
    this.cells=[...cellMap.values()]
  }

  private releaseDetail(model:DeferredModel):void{
    for(const g of [model.geometry,model.reflected])if(g){
      this.dropGeometry(g)
      for(const key of Object.keys(g.attributes))g.deleteAttribute(key)
      g.setIndex(null);g.boundingSphere=null
    }
    model.ready=false;this.detailCache.delete(model);this.stats.detailCacheBytes-=model.bytes
  }

  private makeDetailRoom(bytes:number):boolean{
    if(bytes>DETAIL_CACHE_BYTES)return false
    for(const old of this.detailCache){
      if(this.stats.detailCacheBytes+bytes<=DETAIL_CACHE_BYTES)break
      const inUse=(g:THREE.BufferGeometry)=>this.usedGeometry.has(g)||this.planGeometry.has(g)
      if(!inUse(old.geometry)&&!(old.reflected&&inUse(old.reflected)))this.releaseDetail(old)
    }
    return this.stats.detailCacheBytes+bytes<=DETAIL_CACHE_BYTES
  }

  private updateDetails(invalidate:()=>void):void{
    if(!this.detailRead||!this.signal||this.signal.aborted||this.stats.pendingDetailPacks||!this.detailRequests.size)return
    const ordered=[...this.detailRequests].sort((a,b)=>b[1]-a[1])
    const candidate=ordered.find(([detail])=>!detail.ready&&!this.detailFailures.has(detail.record.url)&&this.makeDetailRoom(detail.bytes))?.[0]
    if(!candidate)return
    const url=candidate.record.url,signal=this.signal
    this.stats.pendingDetailPacks=1
    void this.detailRead(url,signal).then(async buffer=>{
      if(this.disposed||signal.aborted)return
      let batchBytes=0,batchCount=0,changed=false
      for(const [detail] of [...this.detailRequests]){
        if(detail.ready||detail.record.url!==url)continue
        if(batchCount&&(batchBytes+detail.bytes>3*1024**2||batchCount>=6)){
          // Publish finished levels before yielding; the previous source
          // level stays visible while the remaining typed arrays are built.
          this.signature='';invalidate()
          await new Promise<void>(resolve=>setTimeout(resolve,0))
          if(this.disposed||signal.aborted)return
          batchBytes=batchCount=0
        }
        if(!this.detailRequests.has(detail)||!this.makeDetailRoom(detail.bytes))continue
        this.geometry(detail.record,buffer,detail.geometry)
        if(detail.reflected)this.reflected(detail.geometry,detail.reflected)
        detail.ready=true;this.detailCache.add(detail);this.stats.detailCacheBytes+=detail.bytes;changed=true
        batchBytes+=detail.bytes;batchCount++
      }
      if(changed)this.signature=''
    }).catch(error=>{
      if(this.disposed||signal.aborted)return
      this.detailFailures.add(url);console.warn('无法加载更精细的源模型，保留当前层级',error)
    }).finally(()=>{
      this.stats.pendingDetailPacks=0
      if(!this.disposed&&!signal.aborted)invalidate()
    })
  }

  private object(batch:Batch,index:number):THREE.InstancedMesh {
    let object=batch.objects.get(index)
    if(!object){
      const level=batch.levels[index]
      object=new THREE.InstancedMesh(level.geometry,level.materials,batch.matrices.length/16);object.visible=false;object.frustumCulled=false
      object.name='original:'+batch.name;object.userData.sourceAsset=batch.asset;object.userData.displayLod=index
      object.instanceMatrix.setUsage(THREE.DynamicDrawUsage);batch.objects.set(index,object);this.root.add(object)
    }
    return object
  }

  private plan(camera:THREE.Camera,height:number,budget:SourceSceneBudget,terrainTriangles:number,terrainBytes:number):void {
    this.view=[];this.detailRequests.clear()
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const root=this.root.matrixWorld,radiusScale=Math.max(1,Math.abs(this.root.scale.y)),pixelScale=camera.projectionMatrix.elements[5]*height
    const worldToView=this.matrix.multiplyMatrices(camera.matrixWorldInverse,root).elements
    const upgrades:Visible[]=[],refs=new Map<THREE.BufferGeometry,number>()
    let triangles=terrainTriangles,bytes=terrainBytes
    for(const cell of this.cells){
      if(!this.frustum.intersectsBox(this.box.copy(cell.bounds).applyMatrix4(root)))continue
      for(const {batch,index} of cell.items){
        const offset=index*4,centers=batch.centers
        this.sphere.center.fromArray(centers,offset).applyMatrix4(root);this.sphere.radius=centers[offset+3]*radiusScale
        if(!this.frustum.intersectsSphere(this.sphere))continue
        const depth=-(worldToView[2]*centers[offset]+worldToView[6]*centers[offset+1]+worldToView[10]*centers[offset+2]+worldToView[14])
        const pixels=this.sphere.radius*pixelScale/Math.max(1,depth),last=batch.levels.length-1,mid=Math.floor(last/2)
        if(this.overview?.covers(batch.key)){
          this.view.push({batch,index,pixels,desired:0,level:0,score:0,merged:true})
          continue
        }
        let desired=pixels>256?last:pixels>=64?mid:0
        const prior=batch.prior[index]
        if(desired>prior&&pixels<(desired>mid?256:64)*1.2)desired=prior
        if(desired<prior&&pixels>(prior>mid?256:64)*.8)desired=prior
        const low=batch.levels[0],count=refs.get(low.geometry)??0
        if(!count)bytes+=low.bytes
        refs.set(low.geometry,count+1);triangles+=low.triangles
        const item={batch,index,pixels,desired,level:0,score:desired?pixels*pixels/Math.max(1,batch.levels[desired].triangles-low.triangles):0}
        this.view.push(item)
        if(desired>0)upgrades.push(item)
      }
    }
    this.stats.minimumTriangles=triangles
    if(triangles>budget.triangles)throw new SceneBudgetError(`最低已验证显示层级仍需 ${Math.round(triangles/10000)} 万面，超过当前 ${Math.round(budget.triangles/10000)} 万面安全预算。已停止 3D，未删除任何地图物体。`)
    if(bytes>budget.geometryBytes)throw new SceneBudgetError('最低显示层级的几何驻留超过安全预算，已停止 3D。')
    // Most panorama instances are already at their lowest LOD. Only sort
    // contenders for an upgrade, and compute their scores once.
    upgrades.sort((a,b)=>b.score-a.score)
    for(const v of upgrades){
      let requested=false
      for(let next=v.desired;next>0;next--){
        const low=v.batch.levels[0],high=v.batch.levels[next],delta=high.triangles-low.triangles
        const extra=(refs.has(high.geometry)?0:high.bytes)-(refs.get(low.geometry)===1?low.bytes:0)
        if(triangles+delta>budget.triangles||bytes+extra>budget.geometryBytes)continue
        if(high.deferred&&!high.deferred.ready){
          if(!requested&&!this.detailFailures.has(high.deferred.record.url)){
            this.detailRequests.set(high.deferred,Math.max(v.score,this.detailRequests.get(high.deferred)??0));requested=true
          }
          continue
        }
        triangles+=delta;bytes+=extra;refs.set(low.geometry,refs.get(low.geometry)!-1)
        if(refs.get(low.geometry)===0)refs.delete(low.geometry)
        refs.set(high.geometry,(refs.get(high.geometry)??0)+1);v.level=next;break
      }
    }
    for(const item of this.view)item.batch.prior[item.index]=item.level
    this.planGeometry=new Set(refs.keys());this.planBytes=bytes-terrainBytes;this.planTriangles=triangles
  }

  private collectDemands(extraDemands:Map<string,TextureDemand>):void {
    this.demands=new Map(extraDemands)
    if(this.mode!=='material')return
    // One footprint per batch/LOD, not one texture lookup per instance.
    const footprints=new Map<Level,number>()
    for(const item of this.view){
      const level=item.batch.levels[item.level]
      if(item.pixels>(footprints.get(level)??0))footprints.set(level,item.pixels)
    }
    const permanent=this.pool!.permanentColor
    for(const [level,footprint] of footprints)for(const {id,density,color,colorId} of level.textures){
      const pixels=footprint*density
      if(permanent&&pixels<(color?46:128))continue
      const priority=Math.max(1,pixels)*(color?2:1),prior=this.demands.get(id)
      if(!prior||priority>prior.priority)this.demands.set(id,{priority,full:pixels>128||Boolean(prior?.full),pixels:Math.max(pixels,prior?.pixels??0),colorId})
    }
  }

  private dropGeometry(geometry:THREE.BufferGeometry):void {
    const entry=this.gpu.get(geometry)
    if(!entry)return
    geometry.dispose();this.gpu.delete(geometry);this.gpuBytes-=entry.bytes
  }

  private commit(now:number,budget:SourceSceneBudget,terrainBytes:number):void {
    const output:ViewGroups=new Map(),used=new Set<THREE.BufferGeometry>(),delayed=new Set<THREE.BufferGeometry>()
    let spare=budget.triangles-this.planTriangles,extraBytes=0,uploads=0,uploadedBytes=0,more=false,nextWake=Infinity
    let visibleInstances=0,visibleTriangles=this.overview?.triangles??0,lodInstances=0,pendingLods=0
    const cacheLimit=budget.geometryBytes-terrainBytes
    const prepare=(record:Level):boolean=>{
      const {geometry,bytes}=record
      if(this.gpu.has(geometry))return true
      if(delayed.has(geometry))return false
      if(uploads>=12||uploads>0&&uploadedBytes+bytes>4*1024**2){delayed.add(geometry);return false}
      if(this.gpuBytes+bytes>cacheLimit){
        for(const [cached] of this.gpu){
          if(!this.planGeometry.has(cached)&&!used.has(cached))this.dropGeometry(cached)
          if(this.gpuBytes+bytes<=cacheLimit)break
        }
      }
      if(this.gpuBytes+bytes>cacheLimit){delayed.add(geometry);return false}
      this.gpu.set(geometry,{bytes,touched:now});this.gpuBytes+=bytes;uploads++;uploadedBytes+=bytes
      return true
    }
    const colorReadiness=new Map<Level,Map<Level,boolean>>()
    const canShowColor=(previous:Level,next:Level)=>{
      let byPrevious=colorReadiness.get(next)
      if(!byPrevious){byPrevious=new Map();colorReadiness.set(next,byPrevious)}
      const saved=byPrevious.get(previous)
      if(saved!==undefined)return saved
      const ready=[...next.albedo].every(id=>previous.albedo.has(id)||this.pool!.hasRefinedColor(id))
      byPrevious.set(previous,ready);return ready
    }
    for(const v of this.view){
      const {batch,index}=v,target=v.level,desired=batch.levels[target]
      if(v.merged){visibleInstances++;continue}
      const oldIndex=batch.shown[index],old=batch.levels[oldIndex]
      const canRetain=(record:Level)=>this.gpu.has(record.geometry)&&record.triangles-desired.triangles<=spare&&
        (this.planGeometry.has(record.geometry)||used.has(record.geometry)||this.planBytes+extraBytes+record.bytes<=cacheLimit)
      let hold=false
      if(old&&oldIndex<target&&this.mode==='material'&&this.pool!.permanentColor&&canRetain(old)&&!canShowColor(old,desired)){
        if(batch.waitingFor[index]!==target){batch.waitingFor[index]=target;batch.waitUntil[index]=now+450}
        if(now<batch.waitUntil[index]){hold=true;nextWake=Math.min(nextWake,batch.waitUntil[index])}
      }else batch.waitingFor[index]=NOT_SHOWN

      let chosen=target
      if(hold)chosen=oldIndex
      else if(!prepare(desired)){
        more=true
        // The target has not reached this frame's upload quota. Keep drawing
        // the current LOD (or an already resident lower one), not both.
        if(old&&canRetain(old))chosen=oldIndex
        else {
          for(chosen=target-1;chosen>=0&&!canRetain(batch.levels[chosen]);chosen--){}
          if(chosen<0){pendingLods++;continue}
        }
      }
      const level=batch.levels[chosen]
      if(!used.has(level.geometry)&&!this.planGeometry.has(level.geometry))extraBytes+=level.bytes
      used.add(level.geometry)
      spare+=desired.triangles-level.triangles
      batch.shown[index]=chosen
      if(chosen!==target)pendingLods++
      const byLevel=output.get(batch)??new Map<number,number[]>()
      const indices=byLevel.get(chosen)??[]
      indices.push(index);byLevel.set(chosen,indices);output.set(batch,byLevel)
      visibleInstances++;visibleTriangles+=level.triangles
      if(chosen<batch.levels.length-1)lodInstances++
    }
    for(const [batch,levels] of this.displayed)for(const index of levels.keys()){
      if(!output.get(batch)?.has(index))batch.objects.get(index)!.visible=false
    }
    for(const [batch,levels] of output)for(const [index,indices] of levels){
      const object=this.object(batch,index)
      if(!sameIndices(this.matrixLists.get(object),indices)){
        const array=object.instanceMatrix.array as Float32Array
        indices.forEach((source,i)=>array.set(batch.matrices.subarray(source*16,source*16+16),i*16))
        object.instanceMatrix.clearUpdateRanges()
        object.instanceMatrix.addUpdateRange(0,indices.length*16);object.instanceMatrix.needsUpdate=true
        object.count=indices.length;this.matrixLists.set(object,indices)
        this.stats.matricesWritten+=indices.length
      }
      object.visible=true
    }
    for(const geometry of this.usedGeometry)if(!used.has(geometry)){
      const entry=this.gpu.get(geometry);if(entry)entry.touched=now
    }
    this.usedGeometry=used;this.displayed=output;this.geometryPending=more;this.detailWake=nextWake
    this.stats.visibleInstances=visibleInstances;this.stats.visibleTriangles=visibleTriangles;this.stats.lodInstances=lodInstances;this.stats.pendingLods=pendingLods
  }

  update(camera:THREE.Camera,viewportHeight:number,upload:(t:THREE.Texture)=>void,invalidate:()=>void,
    budget:SourceSceneBudget=INITIAL_SOURCE_BUDGET,extraDemands=NO_DEMANDS,terrainTriangles=0,terrainBytes=0,allowOverview=true):boolean{
    if(this.disposed||!this.pool)return false
    this.stats.matricesWritten=0
    this.pool.setBudgets(budget.fullBytes,budget.previewBytes,{maxDimension:budget.textureMaxSize??1024,normalMaxDimension:budget.normalMaxSize??512,uploadBytes:budget.textureUploadBytes??8*1024**2})
    camera.updateMatrixWorld();this.root.updateWorldMatrix(true,false)
    this.overview?.update(camera,this.root.scale.y,allowOverview&&this.mode==='material'&&budget.triangles>=3000000&&budget.geometryBytes>=96*1024**2,invalidate)
    this.stats.overviewCalls=this.overview?.drawCalls??0
    this.stats.overviewGeometryBytes=this.overview?.geometryBytes??0
    terrainTriangles+=this.overview?.triangles??0;terrainBytes+=this.stats.overviewGeometryBytes
    const signature=[...camera.matrixWorld.elements,...camera.projectionMatrix.elements,...this.root.matrixWorld.elements,viewportHeight,budget.triangles,budget.geometryBytes,terrainTriangles,terrainBytes,this.overview?.revision??0].join(',')
    const viewChanged=signature!==this.signature
    if(viewChanged){
      this.signature=signature
      this.plan(camera,viewportHeight,budget,terrainTriangles,terrainBytes)
      this.collectDemands(extraDemands)
    }
    this.updateDetails(invalidate)
    const moreTexture=this.pool.update(this.demands,upload,invalidate,viewChanged)
    const now=Date.now(),newAlbedo=this.seenAlbedo!==this.pool.albedoRevision
    this.seenAlbedo=this.pool.albedoRevision
    if(viewChanged||this.geometryPending||(Number.isFinite(this.detailWake)&&(newAlbedo||now>=this.detailWake)))this.commit(now,budget,terrainBytes)
    let nextWake=this.detailWake
    for(const [geometry,entry] of this.gpu)if(!this.usedGeometry.has(geometry)){
      if(this.gpuBytes+terrainBytes>budget.geometryBytes||now-entry.touched>=2500)this.dropGeometry(geometry)
      else nextWake=Math.min(nextWake,entry.touched+2500)
    }
    this.stats.geometryBytes=this.gpuBytes+this.stats.overviewGeometryBytes
    if(this.timer)clearTimeout(this.timer)
    if(Number.isFinite(nextWake))this.timer=setTimeout(invalidate,Math.max(1,nextWake-now))
    return moreTexture||this.geometryPending
  }

  setMode(mode:string):void{
    this.signature=''
    this.mode=mode
    for(const material of this.materials){material.wireframe=mode==='structure';material.transparent=mode==='height'||material.userData.sourceTransparent;material.opacity=mode==='height'?.24:material.userData.sourceOpacity;material.depthWrite=mode!=='height'&&!material.userData.sourceTransparent;material.needsUpdate=true}
  }
  dispose():void{
    if(this.disposed)return;this.disposed=true;if(this.timer)clearTimeout(this.timer)
    this.overview?.dispose();this.overview=undefined
    this.pool?.dispose();this.pool=null
    for(const b of this.batches)for(const object of b.objects.values()){this.root.remove(object);object.dispose()}
    for(const g of this.geometries)g.dispose();for(const m of this.materials)m.dispose()
    this.batches=[];this.cells=[];this.view=[];this.materials.length=0;this.geometries.clear();this.gpu.clear();this.materialMap.clear();this.materialInfo.clear()
    this.displayed.clear();this.planGeometry.clear();this.usedGeometry.clear();this.demands.clear();this.gpuBytes=0
    this.detailRequests.clear();this.detailCache.clear();this.detailFailures.clear();this.detailRead=undefined
  }
}
