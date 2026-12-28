import { Quaternion, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

/** Keep OrbitControls' rotation, limits and damping, but let an individual
 * gesture orbit a world point other than its optical target. */
export class TacticalOrbitControls extends OrbitControls {
  private pending: { press: PointerEvent; point: Vector3 } | null = null
  private pivot: Vector3 | null = null
  private released = false
  private readonly localEye = new Vector3()
  private readonly translation = new Vector3()
  private readonly inverse = new Quaternion()

  constructor(...args: ConstructorParameters<typeof OrbitControls>) {
    super(...args)
    this.addEventListener('start', () => {
      const pending = this.pending
      this.clearPointerPivot()
      // OrbitControls emits start synchronously from the same DOM dispatch.
      // A microtask can run between native capture and bubble listeners. Use
      // currentTarget instead: a completed/ignored press is no longer current.
      if (pending && pending.press.currentTarget === this.domElement) {
        this.pivot = pending.point
        this.localEye.copy(this.object.position).sub(this.pivot).applyQuaternion(this.inverse.copy(this.object.quaternion).invert())
      }
    })
    this.addEventListener('end', () => { this.released = true })
  }

  /** Reserve the modified left drag for the camera, even on a sky miss. */
  preparePointerOrbit(event: PointerEvent, projection: { pickWorldAtClient(x: number, y: number): Vector3 | null }): boolean {
    if (!this.enabled || !this.enableRotate || event.button !== 0 || event.pointerType !== 'mouse' ||
        !(event.shiftKey || event.ctrlKey || event.metaKey)) return false
    const point = projection.pickWorldAtClient(event.clientX,event.clientY)
    this.pending = point && { press:event, point }
    return true
  }

  clearPointerPivot(): void {
    this.pending = null; this.pivot = null; this.released = false
  }

  override update(deltaTime?: number | null): boolean {
    const moving = super.update(deltaTime)
    const pivot = this.pivot
    if (!pivot) return moving

    // Rebuild the eye about the picked point using the raw orbit's rotation.
    // Move the look target by the same correction so there is no recentering
    // on pointerdown and the point stays at its original screen position.
    const correction = this.translation.copy(this.localEye).applyQuaternion(this.object.quaternion).add(pivot).sub(this.object.position)
    this.object.position.add(correction); this.target.add(correction)
    if (!moving && this.released) this.clearPointerPivot()
    return moving
  }
}
