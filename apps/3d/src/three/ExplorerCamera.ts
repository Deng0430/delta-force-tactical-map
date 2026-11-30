import * as THREE from 'three'

export type ExplorationMode = 'orbit' | 'walk' | 'fly'
const MOVEMENT = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'Space', 'KeyQ', 'KeyE'])
// Ignore cursor-warp / resumed-input spikes rather than turning a full circle.
// Ordinary deltas retain the existing sensitivity, with no per-frame smoothing.
const MAX_LOOK_EVENT_DELTA = 512

/** Continuous eye-height navigation. No separate render loop: held keys request
 * another frame from the existing demand scheduler, and idle exploration sleeps. */
export class ExplorerCamera {
  mode: ExplorationMode = 'orbit'
  private keys = new Set<string>()
  private lastSpace = -Infinity
  private yaw = 0
  private pitch = 0
  private verticalSpeed = 0
  private saved: { position: THREE.Vector3; target: THREE.Vector3; fov: number } | null = null
  private lookDragging = false
  private lastPointer = { x: 0, y: 0 }
  private pointerLocked = false
  private skipLockedMove = true

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly element: HTMLElement,
    private readonly target: THREE.Vector3, private readonly ground: (x: number, z: number) => number,
    private readonly invalidate: () => void, private readonly onMode: (mode: ExplorationMode) => void) {
    window.addEventListener('keydown', this.keydown); window.addEventListener('keyup', this.keyup)
    window.addEventListener('blur', this.clearKeys)
    document.addEventListener('visibilitychange', this.visibility)
    document.addEventListener('mousemove', this.mousemove)
    document.addEventListener('pointerlockchange', this.pointerlockchange)
    element.addEventListener('pointerdown', this.pointerdown)
    window.addEventListener('pointerup', this.pointerup)
    window.addEventListener('pointercancel', this.pointerup)
  }

  enter(): void {
    if (this.mode !== 'orbit') return
    this.saved = { position: this.camera.position.clone(), target: this.target.clone(), fov: this.camera.fov }
    const direction = this.target.clone().sub(this.camera.position).normalize()
    this.yaw = Math.atan2(-direction.x, -direction.z); this.pitch = -.08
    this.camera.position.copy(this.target); this.camera.position.y = this.ground(this.target.x, this.target.z) + 1.7
    this.camera.fov = 68; this.camera.near = .08; this.camera.updateProjectionMatrix()
    this.mode = 'walk'; this.verticalSpeed = 0; this.lastSpace = -Infinity
    this.orient(); this.onMode(this.mode); this.invalidate()
  }

  exit(): void {
    if (this.mode === 'orbit') return
    if (document.pointerLockElement === this.element) document.exitPointerLock()
    if (this.saved) { this.camera.position.copy(this.saved.position); this.target.copy(this.saved.target); this.camera.fov = this.saved.fov }
    this.camera.near = 1; this.camera.updateProjectionMatrix(); this.camera.lookAt(this.target)
    this.mode = 'orbit'; this.saved = null; this.clearKeys(); this.onMode(this.mode); this.invalidate()
  }

  private orient(): void {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    this.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10))
  }
  setBearing(degrees: number): void { this.yaw = THREE.MathUtils.euclideanModulo(THREE.MathUtils.degToRad(degrees) + Math.PI, Math.PI * 2) - Math.PI; this.orient(); this.invalidate() }
  private editing(event: KeyboardEvent): boolean {
    const target = event.target
    return target instanceof Element && Boolean(target.closest('input,textarea,select,[contenteditable=true],[role=dialog]'))
  }
  private keydown = (event: KeyboardEvent) => {
    if (this.mode === 'orbit' || this.editing(event) || event.metaKey || event.altKey) return
    const control = event.code === 'ControlLeft' || event.code === 'ControlRight'
    // In flight Ctrl is a movement key, including Ctrl+WASD/Shift. Outside
    // flight, and for non-movement combinations, keep normal Ctrl shortcuts.
    if ((control || event.ctrlKey) && (this.mode !== 'fly' || !MOVEMENT.has(event.code))) return
    if (event.code === 'Escape') { this.clearKeys(); return }
    if (!MOVEMENT.has(event.code)) return
    event.preventDefault(); event.stopPropagation()
    if (event.code === 'Space' && !event.repeat) {
      const now = performance.now()
      if (now - this.lastSpace <= 320) {
        this.mode = this.mode === 'fly' ? 'walk' : 'fly'; this.verticalSpeed = 0
        this.lastSpace = -Infinity; this.onMode(this.mode)
      } else this.lastSpace = now
    }
    this.keys.add(event.code); this.invalidate()
  }
  private keyup = (event: KeyboardEvent) => { if (this.keys.delete(event.code)) this.invalidate() }
  private clearKeys = () => { this.keys.clear(); this.lookDragging = false; this.skipLockedMove = true }
  private visibility = () => { if (document.hidden) this.clearKeys() }
  private pointerlockchange = () => {
    const locked = document.pointerLockElement === this.element
    if (locked === this.pointerLocked) return
    this.pointerLocked = locked; this.lookDragging = false; this.skipLockedMove = true
    if (!locked) { this.clearKeys(); this.invalidate() }
  }
  private pointerdown = (event: PointerEvent) => {
    if (this.mode === 'orbit' || event.button !== 0 && event.button !== 2) return
    event.preventDefault()
    this.element.focus(); this.lastPointer = { x: event.clientX, y: event.clientY }; this.lookDragging = true
    if (event.button === 0 && document.pointerLockElement !== this.element) {
      try { const promise = this.element.requestPointerLock?.(); if (promise instanceof Promise) void promise.catch(() => {}) } catch { /* Drag-to-look remains available. */ }
    }
  }
  private pointerup = () => { this.lookDragging = false }
  private mousemove = (event: MouseEvent) => {
    if (this.mode === 'orbit' || document.hidden) return
    const locked = document.pointerLockElement === this.element
    if (locked !== this.pointerLocked) this.pointerlockchange()
    if (!locked && !this.lookDragging) return
    // Pointer lock can warp the cursor; its first sample isn't a reliable delta.
    if (locked && this.skipLockedMove) { this.skipLockedMove = false; return }
    const dx = locked ? event.movementX : event.clientX - this.lastPointer.x, dy = locked ? event.movementY : event.clientY - this.lastPointer.y
    this.lastPointer = { x: event.clientX, y: event.clientY }
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.max(Math.abs(dx), Math.abs(dy)) > MAX_LOOK_EVENT_DELTA || !dx && !dy) return
    this.yaw = THREE.MathUtils.euclideanModulo(this.yaw - dx * .0025 + Math.PI, Math.PI * 2) - Math.PI
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * .0025, -Math.PI * .48, Math.PI * .48)
    this.orient(); this.invalidate()
  }

  update(seconds: number): boolean {
    if (this.mode === 'orbit') return false
    const dt = Math.min(.05, Math.max(0, seconds)), movement = new THREE.Vector3()
    const forward = this.camera.getWorldDirection(new THREE.Vector3())
    if (this.mode === 'walk') forward.setY(0).normalize()
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()
    if (this.keys.has('KeyW')) movement.add(forward)
    if (this.keys.has('KeyS')) movement.sub(forward)
    if (this.keys.has('KeyD')) movement.add(right)
    if (this.keys.has('KeyA')) movement.sub(right)
    if (this.mode === 'fly') {
      if (this.keys.has('Space') || this.keys.has('KeyE')) movement.y += 1
      if (this.keys.has('KeyQ') || this.keys.has('ControlLeft') || this.keys.has('ControlRight')) movement.y -= 1
    }
    const speed = (this.mode === 'fly' ? 12 : 4.5) * (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 3 : 1)
    if (movement.lengthSq()) this.camera.position.addScaledVector(movement.normalize(), dt * speed)
    this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -598, 598)
    this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -598, 598)
    const floor = this.ground(this.camera.position.x, this.camera.position.z) + 1.7
    if (this.mode === 'walk') {
      // Walk up the source terrain; leaving flight settles with gravity.
      if (this.camera.position.y > floor + .03) { this.verticalSpeed -= 18 * dt; this.camera.position.y = Math.max(floor, this.camera.position.y + this.verticalSpeed * dt) }
      else { this.camera.position.y = floor; this.verticalSpeed = 0 }
    } else this.camera.position.y = THREE.MathUtils.clamp(this.camera.position.y, floor, 1200)
    this.orient()
    return this.keys.size > 0 || this.mode === 'walk' && this.camera.position.y > floor + .03
  }

  suspend(): void { this.clearKeys(); if (document.pointerLockElement === this.element) document.exitPointerLock() }
  dispose(): void {
    this.suspend()
    window.removeEventListener('keydown', this.keydown); window.removeEventListener('keyup', this.keyup); window.removeEventListener('blur', this.clearKeys)
    document.removeEventListener('visibilitychange', this.visibility); document.removeEventListener('mousemove', this.mousemove)
    document.removeEventListener('pointerlockchange', this.pointerlockchange)
    this.element.removeEventListener('pointerdown', this.pointerdown); window.removeEventListener('pointerup', this.pointerup)
    window.removeEventListener('pointercancel', this.pointerup)
  }
}
