import { Vector3 } from 'three'
import type { TrenchScene } from './TrenchScene'

type TestSurface = Pick<TrenchScene, 'sampleDisplayHeight' | 'isTerrainOpening' | 'displayRevision' | 'exaggeration'>
  & { collision: Pick<TrenchScene['collision'], 'occludes'> }
type Sight = { eye: Vector3; anchor: Vector3; revision: number; scale: number; blocked: boolean }

/** DOM labels cannot participate in the WebGL depth pass. Test just their
 * anchors, sharing results between a marker and its tooltip. A head turn
 * without a translation changes the projection but not this sight line. */
export class FirstPersonVisibility {
  private readonly cache = new WeakMap<object, Sight>()
  constructor(private readonly terrain: TestSurface) {}

  blocked(key: object, eye: Vector3, anchor: Vector3): boolean {
    const { displayRevision: revision, exaggeration: scale } = this.terrain
    const last = this.cache.get(key)
    if (last && last.revision === revision && last.scale === scale && last.anchor.equals(anchor)
        && last.eye.distanceToSquared(eye) < .01) return last.blocked
    const blocked = this.crossesGround(eye, anchor) || this.terrain.collision.occludes(eye, anchor, scale)
    if (last) {
      last.eye.copy(eye); last.anchor.copy(anchor)
      last.revision = revision; last.scale = scale; last.blocked = blocked
    } else this.cache.set(key, { eye: eye.clone(), anchor: anchor.clone(), revision, scale, blocked })
    return blocked
  }

  private crossesGround(a: Vector3, b: Vector3): boolean {
    const dx = b.x-a.x, dy = b.y-a.y, dz = b.z-a.z
    const steps = Math.max(2, Math.ceil(Math.hypot(dx,dz)))
    let before = a.y - this.terrain.sampleDisplayHeight(a.x,a.z) * this.terrain.exaggeration
    for (let i=1; i<=steps; i++) {
      const t = i/steps, x = a.x + dx*t, z = a.z + dz*t
      const after = a.y + dy*t - this.terrain.sampleDisplayHeight(x,z) * this.terrain.exaggeration
      // From a tunnel the crossing can also be upwards. A label sitting
      // exactly on the ground is not itself an obstruction.
      if ((before > 0 && after < -.015) || (before < 0 && after > .015)) {
        const crossing = (i-1 + before/(before-after))/steps
        if (!this.terrain.isTerrainOpening(a.x+dx*crossing, a.z+dz*crossing)) return true
      }
      if (Math.abs(after) > .015) before = after
    }
    return false
  }
}
