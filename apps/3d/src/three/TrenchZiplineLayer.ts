import * as THREE from 'three'
import ziplines from '../config/trenchZiplines.json'

export const trenchZiplineBufferUrl = ziplines.url

/** Static, source-placed models only. The ropes/anchors are not new collision
 * barriers and don't implement the game's interaction or animation. */
export class TrenchZiplineLayer {
  readonly group = new THREE.Group()
  private readonly geometry: THREE.BufferGeometry[] = []
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>([
    ['steel', new THREE.MeshStandardMaterial({ color:'#636b65', roughness:.8, metalness:.28, side:THREE.DoubleSide })],
    ['anchor', new THREE.MeshStandardMaterial({ color:'#555852', roughness:.87, metalness:.18, side:THREE.DoubleSide })],
    ['cable', new THREE.MeshStandardMaterial({ color:'#424941', roughness:.7, metalness:.35, side:THREE.DoubleSide })],
  ])

  constructor(buffer: ArrayBuffer) {
    this.group.name = 'trench-source-ziplines'
    try {
      for (const model of ziplines.models) {
        const geo = new THREE.BufferGeometry();this.geometry.push(geo)
        geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(buffer,model.position.offset,model.position.count*3),3))
        geo.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(buffer,model.normal.offset,model.normal.count*3),3))
        geo.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(buffer,model.uv.offset,model.uv.count*2),2))
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(buffer,model.index.offset,model.index.count),1))
        geo.computeBoundingSphere()
        const mesh=new THREE.InstancedMesh(geo,this.materials.get(model.material)!,model.placements.length)
        model.placements.forEach((placement,i)=>mesh.setMatrixAt(i,new THREE.Matrix4().fromArray(placement.matrix)))
        mesh.name='zipline:'+model.name
        mesh.userData.sourceAsset=model.source.asset
        mesh.userData.componentNames=model.placements.map(p=>p.name)
        mesh.computeBoundingSphere()
        this.group.add(mesh)
      }
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  setMode(mode: string): void {
    for (const material of this.materials.values()) {
      material.wireframe = mode === 'structure'
      material.transparent = mode === 'height'
      material.opacity = mode === 'height' ? .24 : 1
      material.depthWrite = mode !== 'height'
      material.needsUpdate = true
    }
  }

  dispose(): void {
    for (const object of this.group.children) (object as THREE.InstancedMesh).dispose()
    this.geometry.forEach(geometry=>geometry.dispose());this.geometry.length=0
    this.materials.forEach(material=>material.dispose());this.materials.clear()
    this.group.removeFromParent();this.group.clear()
  }
}
