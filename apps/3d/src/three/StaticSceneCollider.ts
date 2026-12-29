import * as THREE from 'three'

type IndexArray = Uint16Array | Uint32Array
interface Node { bounds: THREE.Box3; begin: number; end: number; left?: Node; right?: Node }
export type ScenePhase = 'standard' | 'event'
interface Shape { positions: Float32Array; indices: IndexArray; bounds: THREE.Box3; faces?: Uint32Array; tree?: Node; phase?: ScenePhase }
interface Placement { shape: Shape; matrix: THREE.Matrix4; inverse: THREE.Matrix4; bounds: THREE.Box3 }

const RADIUS = .28, EYE_HEIGHT = 1.7, CELL = 16, SKIN = .0001

/** Static visual-geometry collision, not recovered Unreal physics. Shapes/BVHs
 * are shared across instances; only nearby placements and triangles are tested.
 * This index never follows render visibility, culling or temporary LOD hiding. */
export class StaticSceneCollider {
  private activePhase: ScenePhase = 'standard'
  private shapes = new Map<string | number, Shape>()
  private placements: Placement[] = []
  private cells = new Map<string, number[]>()
  private large: number[] = []
  private candidates = new Set<number>()
  private box = new THREE.Box3()
  private localBox = new THREE.Box3()
  private triangle = new THREE.Triangle()
  private capsuleA = new THREE.Vector3()
  private capsuleB = new THREE.Vector3()
  private onCapsule = new THREE.Vector3()
  private onTriangle = new THREE.Vector3()
  private normal = new THREE.Vector3()
  private scratch = Array.from({ length: 9 }, () => new THREE.Vector3())
  private ray = new THREE.Ray()
  private readonly floorRay = new THREE.Ray(new THREE.Vector3(),new THREE.Vector3(0,-1,0))
  private readonly floorHit = new THREE.Vector3()
  private readonly sight = new THREE.Ray()
  private readonly localSight = new THREE.Ray()
  private readonly sightChecked = new Set<number>()
  private heightScale = 1
  readonly stats = { shapes: 0, instances: 0, builtTrees: 0, triangleTests: 0 }

  setPhase(phase: ScenePhase): void { this.activePhase = phase }

  add(id: string | number, positions: Float32Array, indices: IndexArray, matrices: Float32Array, phase?: ScenePhase): void {
    const shape: Shape = { positions, indices, bounds: new THREE.Box3().setFromArray(positions), phase }
    this.shapes.set(id, shape)
    for (let i = 0; i < matrices.length; i += 16) {
      const matrix = new THREE.Matrix4().fromArray(matrices, i)
      const item = { shape, matrix, inverse: matrix.clone().invert(), bounds: shape.bounds.clone().applyMatrix4(matrix) }
      const index = this.placements.length; this.placements.push(item); this.index(item, index)
    }
    this.stats.shapes = this.shapes.size; this.stats.instances = this.placements.length
  }

  /** Upgrade once when source fine data arrives, never when a render LOD swaps. */
  refine(id: string | number, positions: Float32Array, indices: IndexArray): void {
    const shape = this.shapes.get(id)
    if (!shape || indices.length <= shape.indices.length) return
    Object.assign(shape, { positions, indices, bounds: new THREE.Box3().setFromArray(positions), tree: undefined, faces: undefined })
    this.placements.forEach((item, index) => {
      if (item.shape !== shape) return
      item.bounds.copy(shape.bounds).applyMatrix4(item.matrix); this.index(item, index)
    })
  }

  private index(item: Placement, index: number): void {
    const minX = Math.floor(item.bounds.min.x / CELL), maxX = Math.floor(item.bounds.max.x / CELL)
    const minZ = Math.floor(item.bounds.min.z / CELL), maxZ = Math.floor(item.bounds.max.z / CELL)
    if ((maxX - minX + 1) * (maxZ - minZ + 1) > 64) { this.large.push(index); return }
    for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
      const key = `${x}:${z}`, values = this.cells.get(key) ?? []
      values.push(index); this.cells.set(key, values)
    }
  }

  private tree(shape: Shape): Node {
    if (shape.tree) return shape.tree
    const { positions: p, indices: ids } = shape
    const faces = Uint32Array.from({ length: ids.length / 3 }, (_, i) => i)
    const build = (begin: number, end: number): Node => {
      const bounds = new THREE.Box3(), v = new THREE.Vector3()
      for (let i = begin; i < end; i++) for (let c = 0; c < 3; c++) bounds.expandByPoint(v.fromArray(p, ids[faces[i] * 3 + c] * 3))
      const node: Node = { bounds, begin, end }
      if (end - begin <= 12) return node
      const size = bounds.getSize(v), axis = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2
      const center = (face: number) => p[ids[face * 3] * 3 + axis] + p[ids[face * 3 + 1] * 3 + axis] + p[ids[face * 3 + 2] * 3 + axis]
      faces.subarray(begin, end).sort((a, b) => center(a) - center(b))
      const mid = (begin + end) >>> 1
      node.left = build(begin, mid); node.right = build(mid, end); return node
    }
    shape.faces = faces; shape.tree = build(0, faces.length); this.stats.builtTrees++
    return shape.tree
  }

  private capsule(eye: THREE.Vector3): void {
    this.capsuleA.set(eye.x, eye.y - EYE_HEIGHT + RADIUS, eye.z)
    this.capsuleB.set(eye.x, eye.y + .15 - RADIUS, eye.z)
    this.box.setFromPoints([this.capsuleA, this.capsuleB]).expandByScalar(RADIUS)
  }

  // Floor queries, capsule contacts and sight lines must use the same
  // physical state even when both variants are already resident in memory.
  private includeCandidate(id: number): void {
    const phase = this.placements[id].shape.phase
    if (!phase || phase === this.activePhase) this.candidates.add(id)
  }

  private nearby(): void {
    this.candidates.clear()
    for (const id of this.large) this.includeCandidate(id)
    for (let x = Math.floor(this.box.min.x / CELL); x <= Math.floor(this.box.max.x / CELL); x++) {
      for (let z = Math.floor(this.box.min.z / CELL); z <= Math.floor(this.box.max.z / CELL); z++) {
        for (const id of this.cells.get(`${x}:${z}`) ?? []) this.includeCandidate(id)
      }
    }
  }

  /** Test a finite camera-to-marker segment. Walk short spans of the collision
   * grid so a diagonal view doesn't query every building in a whole quadrant.
   * The exact hit is in mesh coordinates, including mirrored instances. */
  occludes(eye: THREE.Vector3, anchor: THREE.Vector3, heightScale = 1): boolean {
    const [start,end,a,b,localEnd,hit] = this.scratch
    const length = eye.distanceTo(anchor)
    if (!Number.isFinite(length) || length < .25) return false
    // Ignore surfaces touching the camera near plane or the anchor itself.
    start.copy(eye).lerp(anchor,.08 / length)
    end.copy(anchor).lerp(eye,.14 / length)
    start.y /= heightScale; end.y /= heightScale
    const ray = this.sight, local = this.localSight, tri = this.triangle
    ray.origin.copy(start); ray.direction.subVectors(end,start).normalize()
    this.sightChecked.clear()
    const spans = Math.max(1,Math.ceil(Math.max(Math.abs(end.x-start.x),Math.abs(end.z-start.z)) / CELL))
    a.copy(start)
    for (let i = 1; i <= spans; i++) {
      b.copy(start).lerp(end,i / spans)
      this.box.min.copy(a).min(b); this.box.max.copy(a).max(b)
      this.nearby()
      for (const id of this.candidates) {
        const item = this.placements[id]
        if (this.sightChecked.has(id) || !this.box.intersectsBox(item.bounds)) continue
        this.sightChecked.add(id)
        if (!ray.intersectsBox(item.bounds)) continue
        local.copy(ray).applyMatrix4(item.inverse)
        const {shape} = item
        if (!local.intersectsBox(shape.bounds)) continue
        const maxSq = localEnd.copy(end).applyMatrix4(item.inverse).distanceToSquared(local.origin)
        // Reuse existing walk BVHs, but don't build one on the render thread
        // for every distant object when a new marker comes into view.
        const blocked = (node?: Node): boolean => {
          if (node && !local.intersectsBox(node.bounds)) return false
          if (node?.left && node.right) return blocked(node.left) || blocked(node.right)
          const stop = node?.end ?? shape.indices.length / 3
          for (let n = node?.begin ?? 0; n < stop; n++) {
            const face = (shape.faces?.[n] ?? n) * 3
            tri.a.fromArray(shape.positions,shape.indices[face]*3)
            tri.b.fromArray(shape.positions,shape.indices[face+1]*3)
            tri.c.fromArray(shape.positions,shape.indices[face+2]*3)
            if (local.intersectTriangle(tri.a,tri.b,tri.c,false,hit) && hit.distanceToSquared(local.origin) <= maxSq) return true
          }
          return false
        }
        if (blocked(shape.tree)) return true
      }
      a.copy(b)
    }
    return false
  }

  /** Find supporting source geometry below the feet, not the topmost surface
   * of a building. Query the same spatial index as the walking capsule. */
  floorBelow(x: number,z: number,top: number,bottom: number,heightScale = 1): number | null {
    if (bottom > top) return null
    const scale=Math.max(.01,heightScale), tri=this.triangle, hit=this.floorHit
    this.box.min.set(x,bottom,z);this.box.max.set(x,top,z);this.nearby()
    this.floorRay.origin.set(x,top,z)
    let best=-Infinity
    const visit=(item: Placement,node: Node): void=>{
      if (!this.localBox.intersectsBox(node.bounds)) return
      if (node.left && node.right) { visit(item,node.left);visit(item,node.right);return }
      const {shape,matrix}=item
      for(let n=node.begin;n<node.end;n++) {
        const face=shape.faces![n]*3
        tri.a.fromArray(shape.positions,shape.indices[face]*3).applyMatrix4(matrix);tri.a.y*=scale
        tri.b.fromArray(shape.positions,shape.indices[face+1]*3).applyMatrix4(matrix);tri.b.y*=scale
        tri.c.fromArray(shape.positions,shape.indices[face+2]*3).applyMatrix4(matrix);tri.c.y*=scale
        if(Math.abs(tri.getNormal(this.normal).y)<.4)continue
        if(this.floorRay.intersectTriangle(tri.a,tri.b,tri.c,false,hit)&&hit.y>=bottom&&hit.y>best)best=hit.y
      }
    }
    for(const id of this.candidates){
      const item=this.placements[id]
      this.localBox.copy(this.box);this.localBox.min.y/=scale;this.localBox.max.y/=scale
      if(this.localBox.intersectsBox(item.bounds)){
        this.localBox.applyMatrix4(item.inverse);visit(item,this.tree(item.shape))
      }
    }
    return Number.isFinite(best)?best:null
  }

  /** Exact closest pair between two bounded segments, including parallel edges. */
  private edges(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): number {
    const [u, v, w, pointA, pointB] = this.scratch
    u.subVectors(b, a); v.subVectors(d, c); w.subVectors(a, c)
    const uu = u.lengthSq(), vv = v.lengthSq(), uv = u.dot(v), uw = u.dot(w), vw = v.dot(w)
    let s = 0, t = 0
    if (uu < 1e-12 && vv < 1e-12) { /* Both segments are points. */ }
    else if (uu < 1e-12) t = THREE.MathUtils.clamp(vw / vv, 0, 1)
    else if (vv < 1e-12) s = THREE.MathUtils.clamp(-uw / uu, 0, 1)
    else {
      const den = uu * vv - uv * uv
      s = den > 1e-12 ? THREE.MathUtils.clamp((uv * vw - uw * vv) / den, 0, 1) : 0
      t = (uv * s + vw) / vv
      if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-uw / uu, 0, 1) }
      else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((uv - uw) / uu, 0, 1) }
    }
    pointA.copy(a).addScaledVector(u, s); pointB.copy(c).addScaledVector(v, t)
    const distance = pointA.distanceToSquared(pointB)
    if (distance < this.onCapsule.distanceToSquared(this.onTriangle)) { this.onCapsule.copy(pointA); this.onTriangle.copy(pointB) }
    return distance
  }

  private closest(): number {
    const a = this.capsuleA, b = this.capsuleB, tri = this.triangle
    const point = this.scratch[5], direction = this.scratch[6].subVectors(b, a), length = direction.length()
    this.ray.set(a, direction.multiplyScalar(1 / length))
    const hit = this.ray.intersectTriangle(tri.a, tri.b, tri.c, false, point)
    if (hit && hit.distanceToSquared(a) <= length * length) { this.onCapsule.copy(hit); this.onTriangle.copy(hit); return 0 }
    tri.closestPointToPoint(a, this.onTriangle); this.onCapsule.copy(a)
    tri.closestPointToPoint(b, point)
    if (b.distanceToSquared(point) < this.onCapsule.distanceToSquared(this.onTriangle)) { this.onCapsule.copy(b); this.onTriangle.copy(point) }
    this.edges(a, b, tri.a, tri.b); this.edges(a, b, tri.b, tri.c); this.edges(a, b, tri.c, tri.a)
    return this.onCapsule.distanceToSquared(this.onTriangle)
  }

  private contact(eye: THREE.Vector3, previous: THREE.Vector3, item: Placement, node: Node): boolean {
    if (!this.localBox.intersectsBox(node.bounds)) return false
    if (node.left && node.right) {
      const left = this.contact(eye, previous, item, node.left)
      return this.contact(eye, previous, item, node.right) || left
    }
    const shape = item.shape, tri = this.triangle
    let touched = false
    for (let n = node.begin; n < node.end; n++) {
      const face = shape.faces![n] * 3
      tri.a.fromArray(shape.positions,shape.indices[face]*3).applyMatrix4(item.matrix);tri.a.y*=this.heightScale
      tri.b.fromArray(shape.positions,shape.indices[face+1]*3).applyMatrix4(item.matrix);tri.b.y*=this.heightScale
      tri.c.fromArray(shape.positions,shape.indices[face+2]*3).applyMatrix4(item.matrix);tri.c.y*=this.heightScale
      this.stats.triangleTests++
      const distanceSq = this.closest()
      if (distanceSq >= RADIUS * RADIUS) continue
      const distance = Math.sqrt(distanceSq)
      if (distance > 1e-7) this.normal.subVectors(this.onCapsule, this.onTriangle).multiplyScalar(1 / distance)
      else {
        tri.getNormal(this.normal)
        if (this.normal.dot(this.scratch[7].subVectors(previous, tri.a)) < 0) this.normal.negate()
      }
      if (!this.normal.lengthSq()) continue
      eye.addScaledVector(this.normal, RADIUS - distance + SKIN); this.capsule(eye); touched = true
    }
    return touched
  }

  move(from: THREE.Vector3, to: THREE.Vector3, heightScale = 1): THREE.Vector3 {
    this.heightScale = Math.max(.01, heightScale); this.stats.triangleTests = 0
    const position = from.clone(), delta = to.clone().sub(from)
    // Substeps prevent even thin source walls being skipped during fast flight.
    const count = Math.max(1, Math.ceil(delta.length() / (RADIUS * .5)))
    delta.multiplyScalar(1 / count)
    for (let step = 0; step < count; step++) {
      const previous = position.clone(); position.add(delta); this.capsule(position); this.nearby()
      for (let iteration = 0; iteration < 5; iteration++) {
        let touched = false
        for (const id of this.candidates) {
          const item = this.placements[id]
          // Convert only the query bounds; exact triangle contacts stay in world
          // units, including non-uniform scale, mirrored and elevated instances.
          this.localBox.copy(this.box); this.localBox.min.y /= this.heightScale; this.localBox.max.y /= this.heightScale
          if (!this.localBox.intersectsBox(item.bounds)) continue
          this.localBox.applyMatrix4(item.inverse)
          touched = this.contact(position, previous, item, this.tree(item.shape)) || touched
        }
        if (!touched) break
      }
    }
    return position
  }

  dispose(): void {
    this.shapes.clear(); this.placements.length = 0; this.cells.clear(); this.large.length = 0; this.candidates.clear()
    Object.assign(this.stats,{shapes:0,instances:0,builtTrees:0,triangleTests:0})
  }
}
