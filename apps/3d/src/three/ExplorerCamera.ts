import * as THREE from 'three'

export type ExplorationMode = 'orbit' | 'walk' | 'fly'
export const EXPLORER_EYE_HEIGHT = 1.7
const GRAVITY = 10 // m/s²
const JUMP_SPEED = 4.5 // m/s, just over one metre at the apex
const DOUBLE_JUMP_MS = 320
const MOVEMENT = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'Space', 'KeyQ', 'KeyE'])
// Ignore cursor-warp / resumed-input spikes rather than turning a full circle.
// Ordinary deltas retain the existing sensitivity, with no per-frame smoothing.
const MAX_LOOK_EVENT_DELTA = 512

/** Continuous eye-height navigation. No separate render loop: held keys request
 * another frame from the existing demand scheduler, and idle exploration sleeps. */
export class ExplorerCamera {
  mode: ExplorationMode = 'orbit'
  private keys = new Set<string>()
  private stick = new THREE.Vector2()
  private held = new Set<'fast' | 'rise' | 'descend'>()
  private lastJump: { source:'keyboard'|'pad'; at:number } | null = null
  private yaw = 0
  private pitch = 0
  private verticalSpeed = 0
  private grounded = false
  private saved: { position: THREE.Vector3; target: THREE.Vector3; fov: number } | null = null
  private lookDragging = false
  private lastPointer = { x: 0, y: 0 }
  private pointerLocked = false
  private released = false
  private skipLockedMove = true

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly element: HTMLElement,
    private readonly target: THREE.Vector3, private readonly ground: (x: number, z: number, previous?: THREE.Vector3, spawnFromY?: number) => number,
    private readonly invalidate: () => void, private readonly onMode: (mode: ExplorationMode) => void,
    private readonly resolveMotion?: (from: THREE.Vector3, to: THREE.Vector3) => THREE.Vector3,
    private readonly mapEdge: () => number = () => 598) {
    window.addEventListener('keydown', this.keydown); window.addEventListener('keyup', this.keyup)
    window.addEventListener('blur', this.clearKeys)
    document.addEventListener('visibilitychange', this.visibility)
    document.addEventListener('mousemove', this.mousemove)
    document.addEventListener('pointerlockchange', this.pointerlockchange)
    element.addEventListener('pointerdown', this.pointerdown)
    // A second mouse button pressed while the first is held only fires mousedown.
    element.addEventListener('mousedown', this.secondaryDown)
    window.addEventListener('pointerup', this.pointerup)
    window.addEventListener('pointercancel', this.pointerup)
  }

  private clampToMap(coordinate: number): number {
    const edge = this.mapEdge()
    return THREE.MathUtils.clamp(coordinate, -edge, edge)
  }

  enter(): void {
    if (this.mode !== 'orbit') return
    this.saved = { position: this.camera.position.clone(), target: this.target.clone(), fov: this.camera.fov }
    const direction = this.target.clone().sub(this.camera.position).normalize()
    this.yaw = Math.atan2(-direction.x, -direction.z); this.pitch = -.08
    // The tactical target is an optical focus and may be far away from the
    // eye. Drop vertically from the eye's own X/Z, clamping only off-map views.
    const { x, y, z } = this.camera.position
    const walkX = this.clampToMap(x), walkZ = this.clampToMap(z)
    const ground = this.ground(walkX,walkZ,undefined,y)
    this.camera.position.set(walkX, ground + EXPLORER_EYE_HEIGHT, walkZ)
    this.camera.fov = 68; this.camera.near = .08; this.camera.updateProjectionMatrix()
    this.mode = 'walk'; this.verticalSpeed = 0; this.grounded = true; this.released = false; this.lastJump = null
    this.orient(); this.onMode(this.mode); this.invalidate()
  }

  exit(): void {
    if (this.mode === 'orbit') return
    this.suspend()
    if (this.saved) { this.camera.position.copy(this.saved.position); this.target.copy(this.saved.target); this.camera.fov = this.saved.fov }
    this.camera.near = 1; this.camera.updateProjectionMatrix(); this.camera.lookAt(this.target)
    this.mode = 'orbit'; this.saved = null; this.clearKeys(); this.onMode(this.mode); this.invalidate()
  }

  private orient(): void {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    this.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10))
  }
  /** A stage swap may restore a floor above the prior eye position. Do not
   * keep falling through it or sweep the old capsule up through the ceiling. */
  onFloorRestored(): void {
    this.verticalSpeed = 0
    this.grounded = this.mode === 'walk'
    this.orient()
  }
  setBearing(degrees: number): void { this.yaw = THREE.MathUtils.euclideanModulo(THREE.MathUtils.degToRad(degrees) + Math.PI, Math.PI * 2) - Math.PI; this.orient(); this.invalidate() }
  setStick(right: number, forward: number): void {
    if (this.mode === 'orbit' || !Number.isFinite(right + forward)) return
    this.stick.set(right, forward).clampLength(0,1)
    this.invalidate()
  }
  hold(action: 'fast' | 'rise' | 'descend', down: boolean): void {
    if (down && this.mode !== 'orbit') this.held.add(action)
    else this.held.delete(action)
    this.invalidate()
  }
  jump(): void {
    if (this.mode !== 'walk' || !this.grounded) return
    this.verticalSpeed = JUMP_SPEED
    this.grounded = false
    this.invalidate()
  }
  /** Fire immediately: the stick may own the primary touch, and the second
   * finger won't necessarily generate a browser click. Never combine inputs
   * from the physical keyboard and the on-screen jump pad into a double tap. */
  pressJump(source:'keyboard'|'pad', at = performance.now()): void {
    if (this.mode === 'orbit') return
    const last = this.lastJump
    if (last?.source === source && at >= last.at && at - last.at <= DOUBLE_JUMP_MS) {
      this.toggleFlight()
    } else {
      this.lastJump = { source, at }
      this.jump()
    }
  }
  cancelPadTap(): void {
    if (this.lastJump?.source === 'pad') this.lastJump = null
  }
  toggleFlight(): void {
    if (this.mode === 'orbit') return
    this.mode = this.mode === 'fly' ? 'walk' : 'fly'
    this.held.delete('rise'); this.held.delete('descend')
    this.verticalSpeed = 0; this.grounded = false; this.lastJump = null
    this.onMode(this.mode); this.invalidate()
  }
  releaseTouch(): void {
    this.held.clear(); this.stick.set(0,0); this.cancelPadTap()
  }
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
    if (event.code === 'Escape') { this.suspend(); return }
    if (!MOVEMENT.has(event.code)) return
    event.preventDefault(); event.stopPropagation()
    if (event.code === 'Space' && !event.repeat) this.pressJump('keyboard')
    this.keys.add(event.code); this.invalidate()
  }
  private keyup = (event: KeyboardEvent) => { if (this.keys.delete(event.code)) this.invalidate() }
  private clearKeys = () => { this.keys.clear(); this.releaseTouch(); this.lastJump = null; this.lookDragging = false; this.skipLockedMove = true }
  private visibility = () => { if (document.hidden) this.clearKeys() }
  private pointerlockchange = () => {
    const locked = document.pointerLockElement === this.element
    if (locked && this.released) { document.exitPointerLock(); return }
    if (locked === this.pointerLocked) return
    this.pointerLocked = locked; this.lookDragging = false; this.skipLockedMove = true
    if (!locked) { this.clearKeys(); this.invalidate() }
  }
  private secondaryDown = (event: MouseEvent) => {
    if (event.button !== 2 || this.mode === 'orbit') return
    event.preventDefault()
    this.suspend()
  }
  private pointerdown = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    if (event.button === 2) return this.secondaryDown(event)
    if (this.mode === 'orbit' || event.button !== 0) return
    event.preventDefault()
    this.released = false
    this.element.focus(); this.lastPointer = { x: event.clientX, y: event.clientY }; this.lookDragging = true
    if (document.pointerLockElement !== this.element) {
      try { const promise = this.element.requestPointerLock?.(); if (promise instanceof Promise) void promise.catch(() => {}) } catch { /* Drag-to-look remains available. */ }
    }
  }
  private pointerup = () => { this.lookDragging = false }
  private mousemove = (event: MouseEvent) => {
    if (this.mode === 'orbit' || this.released || document.hidden) return
    const locked = document.pointerLockElement === this.element
    if (locked !== this.pointerLocked) this.pointerlockchange()
    if (!locked && !this.lookDragging) return
    // Pointer lock can warp the cursor; its first sample isn't a reliable delta.
    if (locked && this.skipLockedMove) { this.skipLockedMove = false; return }
    const dx = locked ? event.movementX : event.clientX - this.lastPointer.x, dy = locked ? event.movementY : event.clientY - this.lastPointer.y
    this.lastPointer = { x: event.clientX, y: event.clientY }
    this.lookBy(dx,dy)
  }
  lookBy(dx:number,dy:number):void {
    if (this.mode === 'orbit' || document.hidden) return
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.max(Math.abs(dx), Math.abs(dy)) > MAX_LOOK_EVENT_DELTA || !dx && !dy) return
    this.yaw = THREE.MathUtils.euclideanModulo(this.yaw - dx * .0025 + Math.PI, Math.PI * 2) - Math.PI
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * .0025, -Math.PI * .48, Math.PI * .48)
    this.orient(); this.invalidate()
  }

  update(seconds: number): boolean {
    if (this.mode === 'orbit') return false
    const dt = Math.min(.05, Math.max(0, seconds)), movement = new THREE.Vector3(), previous = this.camera.position.clone()
    const forward = this.camera.getWorldDirection(new THREE.Vector3())
    if (this.mode === 'walk') forward.setY(0).normalize()
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()
    if (this.keys.has('KeyW')) movement.add(forward)
    if (this.keys.has('KeyS')) movement.sub(forward)
    if (this.keys.has('KeyD')) movement.add(right)
    if (this.keys.has('KeyA')) movement.sub(right)
    movement.addScaledVector(right,this.stick.x).addScaledVector(forward,this.stick.y)
    if (this.mode === 'fly') {
      if (this.held.has('rise') || this.keys.has('Space') || this.keys.has('KeyE')) movement.y += 1
      if (this.held.has('descend') || this.keys.has('KeyQ') || this.keys.has('ControlLeft') || this.keys.has('ControlRight')) movement.y -= 1
    }
    const speed = (this.mode === 'fly' ? 12 : 4.5) * (this.held.has('fast') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 3 : 1)
    if (movement.lengthSq()) {
      const strength = Math.min(1,movement.length())
      this.camera.position.addScaledVector(movement.normalize(), dt * speed * strength)
    }
    this.camera.position.x = this.clampToMap(this.camera.position.x)
    this.camera.position.z = this.clampToMap(this.camera.position.z)
    const floor = this.ground(this.camera.position.x, this.camera.position.z, previous) + EXPLORER_EYE_HEIGHT
    if (this.mode === 'walk') {
      // Exterior ground, stairs and lower interior floors share one gravity rule.
      const nextY = previous.y + this.verticalSpeed * dt - .5 * GRAVITY * dt * dt
      this.grounded = nextY <= floor || (this.grounded && previous.y <= floor + .03)
      this.camera.position.y = this.grounded ? floor : nextY
      if (this.grounded) this.verticalSpeed = 0
      else this.verticalSpeed -= GRAVITY * dt
    } else this.camera.position.y = THREE.MathUtils.clamp(this.camera.position.y, floor, 1200)
    if (this.resolveMotion) {
      const desiredY = this.camera.position.y
      let resolved = this.resolveMotion(previous, this.camera.position)
      // A capsule touches a stair riser before its centre reaches the tread.
      // Try up / across / down only on blocked, grounded steps. Every leg
      // must clear the actual walls and ceiling; never bypass collision.
      if (this.mode === 'walk' && this.grounded && movement.lengthSq() &&
          Math.hypot(resolved.x-this.camera.position.x,resolved.z-this.camera.position.z) > .006) {
        const raised = this.resolveMotion(previous, previous.clone().add(new THREE.Vector3(0,.55,0)))
        if (raised.y > previous.y+.53) {
          const across = this.resolveMotion(raised,this.camera.position.clone().setY(raised.y))
          const tread = this.ground(across.x+.4*movement.x,across.z+.4*movement.z,previous)+EXPLORER_EYE_HEIGHT
          const landingY = tread>previous.y && tread<=previous.y+.55 ? Math.max(tread,desiredY) : desiredY
          const landed = this.resolveMotion(across,across.clone().setY(landingY))
          const progress = (p: THREE.Vector3) => (p.x-previous.x)*movement.x+(p.z-previous.z)*movement.z
          if (progress(landed)>progress(resolved)+.001 && landed.y<=previous.y+.551 &&
              Math.hypot(landed.x-this.camera.position.x,landed.z-this.camera.position.z)<.01) resolved=landed
        }
      }
      if (this.mode === 'walk' && this.verticalSpeed < 0 && resolved.y > desiredY + .00001) {
        this.verticalSpeed = 0; this.grounded = true
      } else if (this.verticalSpeed > 0 && resolved.y < desiredY - .00001) {
        this.verticalSpeed = 0 // Hit a ceiling. Keep scheduling the descent.
      }
      this.camera.position.copy(resolved)
    }
    this.orient()
    return this.keys.size > 0 || this.stick.lengthSq()>0 ||
      this.mode === 'fly' && (this.held.has('rise') || this.held.has('descend')) ||
      this.mode === 'walk' && !this.grounded
  }

  suspend(): void {
    this.released = true
    this.clearKeys()
    if (document.pointerLockElement === this.element) document.exitPointerLock()
  }
  dispose(): void {
    this.suspend()
    window.removeEventListener('keydown', this.keydown); window.removeEventListener('keyup', this.keyup); window.removeEventListener('blur', this.clearKeys)
    document.removeEventListener('visibilitychange', this.visibility); document.removeEventListener('mousemove', this.mousemove)
    document.removeEventListener('pointerlockchange', this.pointerlockchange)
    this.element.removeEventListener('pointerdown', this.pointerdown); window.removeEventListener('pointerup', this.pointerup)
    this.element.removeEventListener('mousedown', this.secondaryDown)
    window.removeEventListener('pointercancel', this.pointerup)
  }
}
