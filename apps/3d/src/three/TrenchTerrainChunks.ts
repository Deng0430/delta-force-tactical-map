import * as THREE from 'three'
import type { SourceTextureResidency, TextureDemand } from './SourceTextureResidency'
import type { TerrainTile } from './SourceStreaming'
import type { TerrainOpenings } from './TerrainOpenings'

interface TileState {tile:TerrainTile;mesh:THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;step:number;bounds:THREE.Box3}
const contains=(tile:TerrainTile,x:number,z:number)=>x>=tile.x&&x<=tile.x+tile.sizeX&&z>=tile.z&&z<=tile.z+tile.sizeZ

/** The original one-metre field stays authoritative. Display boundaries always
 * interpolate the common 4m edge so different neighbouring LODs cannot crack. */
export class TrenchTerrainChunks {
  readonly group=new THREE.Group()
  readonly stats={triangles:0,geometryBytes:0,visibleTiles:0}
  revision=0
  private tiles:TileState[]=[]
  private readonly tileIndex=new Map<number,TileState>()
  private readonly minX:number
  private readonly minZ:number
  private readonly maxX:number
  private readonly maxZ:number
  private readonly spanX:number
  private readonly spanZ:number
  private readonly columns:number
  private readonly rows:number
  private geometries=new Map<string,{geometry:THREE.BufferGeometry;touched:number;bytes:number}>()
  private frustum=new THREE.Frustum()
  private matrix=new THREE.Matrix4()
  private box=new THREE.Box3()
  private mode='material'
  private disposed=false

  constructor(tiles:TerrainTile[],private readonly pool:SourceTextureResidency,private height:(x:number,z:number)=>number,minHeight:number,maxHeight:number,
    private readonly openings?:TerrainOpenings){
    this.group.name='source-terrain-chunks'
    this.minX=Math.min(...tiles.map(tile=>tile.x));this.minZ=Math.min(...tiles.map(tile=>tile.z))
    this.maxX=Math.max(...tiles.map(tile=>tile.x+tile.sizeX));this.maxZ=Math.max(...tiles.map(tile=>tile.z+tile.sizeZ))
    this.spanX=Math.max(1,...tiles.map(tile=>tile.sizeX));this.spanZ=Math.max(1,...tiles.map(tile=>tile.sizeZ))
    this.columns=Math.ceil((this.maxX-this.minX)/this.spanX);this.rows=Math.ceil((this.maxZ-this.minZ)/this.spanZ)
    for(const tile of tiles){
      const material=new THREE.MeshStandardMaterial({color:'#ffffff',roughness:.96,metalness:0,side:THREE.DoubleSide})
      pool.register(material,'map',tile.id,[1,1,0,0])
      const mesh=new THREE.Mesh(new THREE.BufferGeometry(),material);mesh.visible=false;mesh.frustumCulled=false;mesh.name=tile.id
      this.group.add(mesh)
      const state={tile,mesh,step:4,bounds:new THREE.Box3(new THREE.Vector3(tile.x,minHeight,tile.z),new THREE.Vector3(tile.x+tile.sizeX,maxHeight,tile.z+tile.sizeZ))}
      this.tiles.push(state)
      this.tileIndex.set(this.tileKey(tile.x,tile.z),state)
    }
  }

  private edgeHeight(tile:TerrainTile,x:number,z:number):number {
    const localX=x-tile.x,localZ=z-tile.z
    if(localX<.001||localX>tile.sizeX-.001){const base=tile.z+Math.floor(localZ/4)*4;return THREE.MathUtils.lerp(this.height(x,base),this.height(x,Math.min(tile.z+tile.sizeZ,base+4)),(z-base)/4)}
    if(localZ<.001||localZ>tile.sizeZ-.001){const base=tile.x+Math.floor(localX/4)*4;return THREE.MathUtils.lerp(this.height(base,z),this.height(Math.min(tile.x+tile.sizeX,base+4),z),(x-base)/4)}
    return this.height(x,z)
  }

  private geometry(tile:TerrainTile,step:number):THREE.BufferGeometry {
    const key=tile.id+':'+step,prior=this.geometries.get(key)
    if(prior){prior.touched=Date.now();return prior.geometry}
    const cols=tile.sizeX/step,rows=tile.sizeZ/step,geometry=new THREE.PlaneGeometry(tile.sizeX,tile.sizeZ,cols,rows)
    geometry.rotateX(-Math.PI/2)
    const p=geometry.getAttribute('position'),uv=geometry.getAttribute('uv'),normal=geometry.getAttribute('normal'),colors=new Float32Array(p.count*3),c=new THREE.Color(),n=new THREE.Vector3()
    for(let i=0;i<p.count;i++){
      const x=tile.x+tile.sizeX/2+p.getX(i),z=tile.z+tile.sizeZ/2+p.getZ(i),y=this.edgeHeight(tile,x,z)
      p.setXYZ(i,x,y,z);uv.setXY(i,tile.uv[0]+(x-tile.x)/tile.sizeX*tile.uv[2],tile.uv[1]+(z-tile.z)/tile.sizeZ*tile.uv[3])
      n.set(this.height(x-1,z)-this.height(x+1,z),2,this.height(x,z-1)-this.height(x,z+1)).normalize();normal.setXYZ(i,n.x,n.y,n.z)
      c.setHSL(.33-THREE.MathUtils.clamp((y+20)/100,0,1)*.26,.35,.4).toArray(colors,i*3)
    }
    geometry.setAttribute('color',new THREE.BufferAttribute(colors,3))
    this.openings?.cut(geometry,tile.x,tile.z,cols,rows,step)
    geometry.computeBoundingSphere()
    const bytes=Object.values(geometry.attributes).reduce((n,a)=>n+a.array.byteLength,0)+(geometry.index?.array.byteLength??0)
    this.geometries.set(key,{geometry,touched:Date.now(),bytes});return geometry
  }

  update(camera:THREE.Camera,viewportHeight:number):Map<string,TextureDemand>{
    const wanted=new Map<string,TextureDemand>();if(this.disposed)return wanted
    camera.updateMatrixWorld();this.group.updateWorldMatrix(true,false)
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const used=new Set<THREE.BufferGeometry>(),point=new THREE.Vector3();let triangles=0,tiles=0
    for(const state of this.tiles){
      const {tile,mesh}=state
      mesh.visible=this.frustum.intersectsBox(this.box.copy(state.bounds).applyMatrix4(this.group.matrixWorld))
      if(!mesh.visible)continue
      point.set(tile.x+tile.sizeX/2,this.height(tile.x+tile.sizeX/2,tile.z+tile.sizeZ/2),tile.z+tile.sizeZ/2).applyMatrix4(this.group.matrixWorld)
      const distance=point.distanceTo(camera.position),prior=state.step
      let step=distance<160?1:distance<400?2:4
      if(step<prior&&distance>(prior===4?400:160)*.8)step=prior
      if(step>prior&&distance<(prior===1?160:400)*1.2)step=prior
      if(state.step!==step){state.step=step;this.revision++}
      if(mesh.geometry.getAttribute('position')===undefined||mesh.geometry!==this.geometries.get(tile.id+':'+step)?.geometry){
        const old=mesh.geometry;mesh.geometry=this.geometry(tile,step)
        if(!old.getAttribute('position'))old.dispose()
      }else this.geometry(tile,step)
      used.add(mesh.geometry);triangles+=(mesh.geometry.index?.count??0)/3;tiles++
      point.applyMatrix4(camera.matrixWorldInverse)
      const pixels=Math.max(tile.sizeX,tile.sizeZ)*camera.projectionMatrix.elements[5]*viewportHeight/Math.max(1,-point.z)
      if(this.mode==='material')wanted.set(tile.id,{priority:pixels,full:pixels>128,pixels})
    }
    for(const [key,entry] of this.geometries)if(!used.has(entry.geometry)){
      // Terrain has no lazy collision/BVH references, so inactive display
      // arrays can be released immediately, not just their GL allocation.
      entry.geometry.dispose();this.geometries.delete(key)
      for(const state of this.tiles)if(state.mesh.geometry===entry.geometry){state.mesh.geometry=new THREE.BufferGeometry()}
    }
    this.stats.triangles=triangles;this.stats.geometryBytes=[...this.geometries.values()].reduce((n,e)=>n+e.bytes,0);this.stats.visibleTiles=tiles
    return wanted
  }

  private tileKey(x:number,z:number):number {
    return Math.min(this.columns-1,Math.floor((x-this.minX)/this.spanX))+
      this.columns*Math.min(this.rows-1,Math.floor((z-this.minZ)/this.spanZ))
  }
  private tileAt(x:number,z:number):TileState|undefined {
    if(x<this.minX||x>this.maxX||z<this.minZ||z>this.maxZ)return undefined
    const state=this.tileIndex.get(this.tileKey(x,z))
    return state&&contains(state.tile,x,z)?state:this.tiles.find(({tile})=>contains(tile,x,z))
  }
  displayHeightVersionAt(x:number,z:number):number|undefined {return this.tileAt(x,z)?.step}
  sampleDisplayHeight(x:number,z:number):number {
    const state=this.tileAt(x,z)
    if(!state)return this.height(x,z)
    const {tile,step}=state,fx=THREE.MathUtils.clamp((x-tile.x)/step,0,tile.sizeX/step-.000001),fz=THREE.MathUtils.clamp((z-tile.z)/step,0,tile.sizeZ/step-.000001)
    const ix=Math.floor(fx),iz=Math.floor(fz),u=fx-ix,v=fz-iz
    const at=(a:number,b:number)=>this.edgeHeight(tile,tile.x+a*step,tile.z+b*step)
    return u+v<=1?at(ix,iz)*(1-u-v)+at(ix+1,iz)*u+at(ix,iz+1)*v:at(ix,iz+1)*(1-u)+at(ix+1,iz)*(1-v)+at(ix+1,iz+1)*(u+v-1)
  }
  setMode(mode:string):void{
    this.mode=mode
    for(const {mesh} of this.tiles){mesh.material.wireframe=mode==='structure';mesh.material.vertexColors=mode==='height';this.pool.setColorEnabled(mesh.material,mode!=='height');mesh.material.needsUpdate=true}
  }
  dispose():void{
    if(this.disposed)return;this.disposed=true
    for(const {mesh} of this.tiles){mesh.geometry.dispose();mesh.material.dispose()}
    for(const entry of this.geometries.values())entry.geometry.dispose()
    this.geometries.clear();this.tileIndex.clear();this.tiles=[];this.group.clear()
  }
}
