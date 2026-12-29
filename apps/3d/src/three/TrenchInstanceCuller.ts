import * as THREE from 'three'

interface Batch { source: THREE.InstancedMesh; visible: THREE.InstancedMesh; centers: Float32Array; geometry: THREE.BufferGeometry }

/** The tactical view keeps its few global instance batches. At eye level,
 * compact visible matrices instead: a distant instance in the same global
 * bounding sphere must not force an entire map's triangles onto the GPU. */
export class TrenchInstanceCuller {
  readonly group=new THREE.Group()
  readonly stats={visibleInstances:0,triangles:0}
  private batches: Batch[]=[]
  private active=false
  private signature=''
  private frustum=new THREE.Frustum()
  private matrix=new THREE.Matrix4()
  private point=new THREE.Vector3()
  private scale=new THREE.Vector3()
  private sphere=new THREE.Sphere()
  constructor(private root: THREE.Group,sources: Map<string | number,THREE.InstancedMesh>,minInstances=32) {
    this.group.name='first-person-visible-instances';this.group.visible=false;root.add(this.group)
    for (const source of sources.values()) {
      // Local phase batches are already bounded to one building and have
      // state-driven visibility. A global proxy would revive the inactive one.
      if (source.count<minInstances || source.userData.phase) continue
      const visible=new THREE.InstancedMesh(source.geometry,source.material,source.count)
      visible.count=0;visible.frustumCulled=false;visible.name='visible:'+source.name
      // The visible subset changes every frame. Reuse the full batch's
      // conservative bounds so pointer picks never cache a stale subset.
      visible.boundingSphere=source.boundingSphere
      visible.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.group.add(visible)
      const batch={source,visible,centers:new Float32Array(source.count*4),geometry:source.geometry}
      this.centers(batch);this.batches.push(batch)
    }
  }
  private centers(batch: Batch): void {
    const source=batch.source,bounds=source.geometry.boundingSphere
    if (!bounds) return
    for (let i=0;i<source.count;i++) {
      source.getMatrixAt(i,this.matrix)
      // Near-detail instances temporarily have a zero base matrix; keep their
      // old cull center until they are restored rather than moving it to zero.
      if (this.matrix.elements[0]===0 && this.matrix.elements[1]===0 && this.matrix.elements[2]===0) continue
      this.point.copy(bounds.center).applyMatrix4(this.matrix);this.scale.setFromMatrixScale(this.matrix)
      batch.centers.set([this.point.x,this.point.y,this.point.z,bounds.radius*Math.max(this.scale.x,this.scale.y,this.scale.z)],i*4)
    }
    batch.geometry=source.geometry
  }
  update(camera: THREE.Camera,enabled: boolean,far=700,height=0,minPixels=0,overview=false): void {
    if (!enabled) {
      if (this.active) this.batches.forEach(batch=>{ batch.source.visible=true })
      this.active=false;this.group.visible=false;this.signature='';return
    }
    this.active=true;this.group.visible=true
    camera.updateMatrixWorld()
    const signature=[...camera.matrixWorld.elements,...camera.projectionMatrix.elements,this.root.scale.y,far,height,minPixels,overview,
      // Catalog buffers are immutable. The legacy renderer swaps in closeups.
      ...(height ? [] : this.batches.flatMap(batch=>[batch.source.geometry.id,batch.source.instanceMatrix.version]))].join(',')
    if (signature===this.signature) return
    this.signature=signature
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    const exaggeration=this.root.scale.y;let total=0,triangles=0
    const pixelScale = height * camera.projectionMatrix.elements[5] / Math.max(.01,minPixels)
    for (const batch of this.batches) {
      if (batch.geometry!==batch.source.geometry) this.centers(batch)
      const {source,visible,centers}=batch
      visible.geometry=source.geometry;visible.material=source.material;source.visible=false
      let count=0, largest=0
      const matrices=source.instanceMatrix.array as Float32Array,target=visible.instanceMatrix.array as Float32Array
      for (let i=0;i<source.count;i++) {
        const p=i*4,m=i*16,r=centers[p+3]*Math.max(1,exaggeration)
        if (matrices[m]===0 && matrices[m+1]===0 && matrices[m+2]===0) continue
        this.sphere.center.set(centers[p],centers[p+1]*exaggeration,centers[p+2]);this.sphere.radius=r
        const distance2 = camera.position.distanceToSquared(this.sphere.center)
        if (distance2>(far+r)**2 || (height && distance2>(pixelScale*r)**2) || !this.frustum.intersectsSphere(this.sphere)) continue
        largest=Math.max(largest,r*r/Math.max(.01,distance2))
        target.set(matrices.subarray(m,m+16),count++*16)
      }
      visible.count=count;visible.visible=count>0
      // An entire batch can share the existing far index range when even
      // its largest visible instance occupies only a few pixels. No new
      // buffers or draw calls. Hysteresis prevents threshold flicker.
      const lod=source.geometry.userData.catalogLod
      if (count && height && lod) {
        const cutoff=(source.geometry.drawRange.start ? 9 : 7)*minPixels
        const distant=overview || largest*(height*camera.projectionMatrix.elements[5])**2 < cutoff*cutoff
        source.geometry.setDrawRange(distant ? lod.detail : 0,distant ? lod.distant : lod.detail)
      }
      if (count) visible.instanceMatrix.needsUpdate=true
      total+=count;triangles+=count*Math.min(source.geometry.drawRange.count,source.geometry.index?.count??0)/3
    }
    this.stats.visibleInstances=total;this.stats.triangles=triangles
  }
  dispose(): void {
    this.batches.forEach(batch=>{ batch.source.visible=true;batch.visible.dispose() })
    this.batches=[];this.group.clear();this.root.remove(this.group)
  }
}
