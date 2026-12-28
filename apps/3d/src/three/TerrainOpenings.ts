import { Float32BufferAttribute, type BufferGeometry } from 'three'

/** Sparse rows in the subdivided terrain grid. Legacy Trench rows use metres. */
export class TerrainOpenings {
  private readonly rows = new Map<number, readonly number[]>()

  constructor(rows: readonly (readonly number[])[], private readonly origin = 0, private readonly spacing = 1) {
    for (const [z, ...runs] of rows) this.rows.set(z, runs)
  }

  contains(x: number, z: number): boolean {
    return this.cellContains((x-this.origin)/this.spacing,(z-this.origin)/this.spacing)
  }

  private cellContains(x: number,z: number): boolean {
    const row = this.rows.get(Math.floor(z))
    if (!row) return false
    for (let i = 0; i < row.length && x >= row[i]; i += 2) if (x < row[i + 1]) return true
    return false
  }

  overlaps(x: number, z: number, sizeX: number, sizeZ: number): boolean {
    return this.intersects((x-this.origin)/this.spacing,(z-this.origin)/this.spacing,sizeX/this.spacing,sizeZ/this.spacing)
  }

  private intersects(x:number,z:number,sizeX:number,sizeZ:number): boolean {
    for (let row = Math.floor(z); row < z + sizeZ; row++) {
      const runs = this.rows.get(row)
      if (runs) for (let i = 0; i < runs.length && runs[i] < x + sizeX; i += 2) if (runs[i + 1] > x) return true
    }
    return false
  }

  /** Subdivide only cut coarse cells. Interpolated vertices lie on the old
   * pair of triangles, so retained terrain and seams agree at every LOD. */
  cut(geometry: BufferGeometry, x: number, z: number, cols: number, rows: number, step: number): void {
    // Work entirely in integer cell indices, including non-integer metre
    // calibrations. UVs and positions still come from the actual plane.
    x=Math.round((x-this.origin)/this.spacing)
    z=Math.round((z-this.origin)/this.spacing)
    step=Math.round(step/this.spacing)
    if (!this.intersects(x,z,cols*step,rows*step)) return
    const original = geometry.index!.array, index: number[] = [], width = cols+1
    const attrs = Object.entries(geometry.attributes)
    const added = attrs.map(() => [] as number[])
    let vertexCount = geometry.getAttribute('position').count
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const wx=x+i*step,wz=z+j*step,a=j*width+i,b=a+width,c=b+1,d=a+1
      if (!this.intersects(wx,wz,step,step)) {
        const offset=(j*cols+i)*6
        for (let k=0;k<6;k++) index.push(original[offset+k])
        continue
      }
      if (step===1) continue
      const vertexIndices = new Map<number, number>()
      const vertex = (dx: number,dz: number): number => {
        if (dx===0&&dz===0) return a
        if (dx===0&&dz===step) return b
        if (dx===step&&dz===step) return c
        if (dx===step&&dz===0) return d
        const key=dz*(step+1)+dx,prior=vertexIndices.get(key)
        if (prior!=null) return prior
        const u=dx/step,v=dz/step
        const weights=u+v<=1 ? [1-u-v,v,0,u] : [0,1-u,u+v-1,1-v]
        for (const [aIndex,[,attr]] of attrs.entries()) for (let k=0;k<attr.itemSize;k++) {
          added[aIndex].push(attr.getComponent(a,k)*weights[0]+attr.getComponent(b,k)*weights[1]+attr.getComponent(c,k)*weights[2]+attr.getComponent(d,k)*weights[3])
        }
        const next=vertexCount++;vertexIndices.set(key,next);return next
      }
      for (let dz=0;dz<step;dz++) for (let dx=0;dx<step;dx++) {
        if (this.cellContains(wx+dx,wz+dz)) continue
        const p=vertex(dx,dz),q=vertex(dx,dz+1),r=vertex(dx+1,dz+1),s=vertex(dx+1,dz)
        index.push(p,q,s,q,r,s)
      }
    }
    for (const [i,[name,attr]] of attrs.entries()) if (added[i].length) {
      const data=new Float32Array(attr.array.length+added[i].length)
      data.set(attr.array);data.set(added[i],attr.array.length)
      geometry.setAttribute(name,new Float32BufferAttribute(data,attr.itemSize))
    }
    geometry.setIndex(index)
  }
}
