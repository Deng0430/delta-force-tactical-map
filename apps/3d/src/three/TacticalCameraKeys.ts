import { MathUtils, Vector3, type PerspectiveCamera } from 'three'

const PAN_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD'])
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], .text-marker-editing'
const MODAL = '[aria-modal="true"], dialog[open], .tb-overlay, .shortcut-help-popover'
const SPACE_ACTION = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="checkbox"], [role="switch"]'
const NORMAL_SPEED = 720
const FAST_SPEED = 2140
// Ctrl is already a modifier for OrbitControls and for system shortcuts.
const CTRL_HOLD_MS = 160

interface OrbitRig {
  target: Vector3
  minDistance: number
  maxDistance: number
}

type MotionKey = { code: string; fast: boolean }
const keyCode = (event: KeyboardEvent) => event.code || (event.key === ' ' ? 'Space' : event.key === 'Control' ? 'ControlLeft' : `Key${event.key.toUpperCase()}`)
const isCtrl = (code: string) => code === 'ControlLeft' || code === 'ControlRight'
const isEditing = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(EDITABLE))

/** Input is sampled once per existing render frame, not on OS key repeats. */
export class TacticalCameraKeys {
  private readonly pressed = new Set<string>()
  private readonly ctrl = new Set<string>()
  private readonly pointers = new Set<number>()
  private readonly right = new Vector3()
  private readonly offset = new Vector3()
  private lastTime: number | null = null
  private quickTap: MotionKey | null = null
  private ctrlTimer = 0
  private descend = false
  private fast = false

  constructor(private readonly camera: PerspectiveCamera, private readonly orbit: OrbitRig,
    private readonly viewportHeight: () => number, private readonly floor: (x: number, z: number) => number,
    private readonly enabled: () => boolean, private readonly invalidate: () => void) {
    window.addEventListener('keydown', this.keydown)
    window.addEventListener('keyup', this.keyup)
    window.addEventListener('blur', this.reset)
    document.addEventListener('visibilitychange', this.reset)
    document.addEventListener('compositionstart', this.stop)
    document.addEventListener('focusin', this.focusin)
    document.addEventListener('pointerdown', this.pointerdown, true)
    document.addEventListener('pointerup', this.pointerup, true)
    document.addEventListener('pointercancel', this.pointerup, true)
  }

  private canMove(): boolean {
    return this.enabled() && !document.hidden && !this.pointers.size
      && !isEditing(document.activeElement) && !document.querySelector(MODAL)
  }
  private wake(): void {
    this.lastTime ??= performance.now()
    this.invalidate()
  }

  private keydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.isComposing || event.keyCode === 229
      || event.key === 'Escape' || event.composedPath().some(isEditing) || !this.canMove()) {
      this.stop(); return
    }
    const code = keyCode(event)
    this.fast = event.shiftKey
    if (isCtrl(code)) {
      if (event.repeat || this.ctrl.has(code)) return
      if (!this.ctrl.size) {
        this.pressed.clear(); this.quickTap = null; this.lastTime = null
        this.ctrlTimer = window.setTimeout(() => {
          this.ctrlTimer = 0
          if (this.ctrl.size && this.canMove()) { this.descend = true; this.wake() }
          else this.stop()
        }, CTRL_HOLD_MS)
      }
      this.ctrl.add(code)
      return
    }
    if (code === 'ShiftLeft' || code === 'ShiftRight' || event.key === 'Shift') return
    // Keep Ctrl+C/V/Z (and browser shortcuts) instead of translating the map.
    if (event.ctrlKey) { this.stop(); return }
    if (!PAN_KEYS.has(code) && code !== 'Space') return
    if (code === 'Space' && event.composedPath().some(node => node instanceof Element && node.closest(SPACE_ACTION))) {
      this.stop(); return
    }
    if (event.repeat && !this.pressed.has(code)) return
    event.preventDefault()
    if (event.repeat || this.pressed.has(code)) return
    this.quickTap = this.pressed.size ? null : { code, fast: this.fast }
    this.pressed.add(code)
    this.wake()
  }

  private keyup = (event: KeyboardEvent): void => {
    const code = keyCode(event)
    this.fast = event.shiftKey
    if (isCtrl(code) && this.ctrl.delete(code) && !this.ctrl.size) {
      window.clearTimeout(this.ctrlTimer); this.ctrlTimer = 0; this.descend = false
    }
    const released = this.pressed.delete(code)
    if (!this.pressed.size && !this.descend) this.lastTime = null
    else if (released) {
      // Releasing one of two opposite keys can resume movement from idle.
      this.lastTime = performance.now(); this.invalidate()
    }
  }

  private pointerdown = (event: PointerEvent): void => { this.stop(); this.pointers.add(event.pointerId) }
  private pointerup = (event: PointerEvent): void => { this.pointers.delete(event.pointerId) }
  private focusin = (event: FocusEvent): void => { if (isEditing(event.target)) this.stop() }
  private reset = (): void => { this.stop(); this.pointers.clear() }
  stop = (): void => {
    this.pressed.clear(); this.ctrl.clear()
    window.clearTimeout(this.ctrlTimer); this.ctrlTimer = 0
    this.lastTime = null; this.quickTap = null; this.descend = false; this.fast = false
  }

  update(now: number): boolean {
    if (!this.pressed.size && !this.descend && !this.quickTap) return false
    if (!this.canMove()) { this.stop(); return false }
    const active = this.pressed.size > 0 || this.descend
    const tap = !active ? this.quickTap : null
    const has = (key: string) => tap ? tap.code === key : this.pressed.has(key)
    const dx = Number(has('KeyD')) - Number(has('KeyA'))
    const forward = Number(has('KeyW')) - Number(has('KeyS'))
    const dy = Number(has('Space')) - Number(this.descend)
    const dt = tap ? 1 / 60 : MathUtils.clamp((now - (this.lastTime ?? now)) / 1000, 0, .05)
    this.quickTap = null; this.lastTime = active ? now : null
    const length = Math.hypot(dx, forward, dy)
    if (!length) return false
    if (!dt) return active
    const { target } = this.orbit
    const { position } = this.camera
    const height = Math.max(1, this.viewportHeight())
    const orbitDistance = position.distanceTo(target)
    const scale = 2 * orbitDistance * Math.tan(MathUtils.degToRad(this.camera.getEffectiveFOV()) / 2) / height
    const distance = dt * scale * ((tap?.fast ?? this.fast) ? FAST_SPEED : NORMAL_SPEED) / length
    if (dx || forward) {
      // Camera right stays defined even in a vertical overhead view.
      this.right.set(1, 0, 0).applyQuaternion(this.camera.quaternion).setY(0).normalize()
      this.offset.set(this.right.x * dx + this.right.z * forward, 0, this.right.z * dx - this.right.x * forward).multiplyScalar(distance)
      position.add(this.offset); target.add(this.offset)
    }
    let elevated = false
    const rise = position.y - target.y
    if (dy && rise > 0) {
      const { minDistance, maxDistance } = this.orbit
      const verticalShare = rise / orbitDistance
      const minHeight = Math.max(target.y + minDistance * verticalShare, this.floor(position.x, position.z) + 2)
      const maxHeight = target.y + maxDistance * verticalShare
      const y = position.y
      const nextY = dy < 0 ? Math.max(Math.min(y, minHeight), y - distance) : Math.min(Math.max(y, maxHeight), y + distance)
      const lift = nextY - y
      if (Math.abs(lift) > 1e-7) {
        // Move the orbit pivot along its level plane so the translated camera
        // looks along the same direction. Keep it at the new optical depth
        // rather than lifting the pivot away from the map with the camera.
        const ratio = lift / rise
        target.x -= (position.x - target.x) * ratio
        target.z -= (position.z - target.z) * ratio
        position.y = nextY
        elevated = true
      }
    }
    return active && Boolean(dx || forward || elevated)
  }

  dispose(): void {
    this.reset()
    window.removeEventListener('keydown', this.keydown)
    window.removeEventListener('keyup', this.keyup)
    window.removeEventListener('blur', this.reset)
    document.removeEventListener('visibilitychange', this.reset)
    document.removeEventListener('compositionstart', this.stop)
    document.removeEventListener('focusin', this.focusin)
    document.removeEventListener('pointerdown', this.pointerdown, true)
    document.removeEventListener('pointerup', this.pointerup, true)
    document.removeEventListener('pointercancel', this.pointerup, true)
  }
}
