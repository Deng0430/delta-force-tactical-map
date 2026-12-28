import { MathUtils, Spherical, Vector3, type PerspectiveCamera } from 'three'
import type { TacticalOrbitControls } from './TacticalOrbitControls'

interface TouchRig {
  camera: PerspectiveCamera
  controls: TacticalOrbitControls
  canvas: HTMLCanvasElement
  enabled(): boolean
  editing(): boolean
  floor(x:number,z:number): number
  edge(): number
  begin(): void
  end(): void
  down(event:PointerEvent): void
  move(event:PointerEvent): void
  up(event:PointerEvent): void
  cancel(): void
  invalidate(): void
}
type Finger = { clientX:number; clientY:number }
const distance = (a:Finger,b:Finger) => Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)
const angle = (a:Finger,b:Finger) => Math.atan2(b.clientY-a.clientY,b.clientX-a.clientX)

/** Own the complete touch sequence. Defer the map press until we know whether
 * this is a drawing/tap or the start of a two-finger camera gesture. */
export class TacticalTouch {
  private readonly rig: TouchRig
  private readonly fingers = new Map<number,PointerEvent>()
  private first: PointerEvent | null = null
  private gesture: 'tap'|'editing'|'pan'|'pair'|'finished' = 'tap'
  private readonly spherical = new Spherical()
  private readonly shift = new Vector3()
  private readonly offset = new Vector3()
  private outside = new Set<number>()
  private height = 1
  constructor(rig:TouchRig) {
    this.rig = rig
    document.addEventListener('pointerdown',this.onStart,true)
    document.addEventListener('pointerup',this.onEnd,true)
    document.addEventListener('pointercancel',this.onEnd,true)
    rig.canvas.addEventListener('pointermove',this.onMove,true)
    rig.canvas.addEventListener('lostpointercapture',this.onLost)
    window.addEventListener('blur',this.reset)
  }
  private consume(event:PointerEvent) {
    // Document-level outside-click listeners still need to close the settings
    // panel. Stop the camera's mouse emulation and the canvas' own controls.
    if (event.type==='pointerdown') event.stopPropagation()
    else event.stopImmediatePropagation()
    if (event.cancelable) event.preventDefault()
  }
  private onStart = (event:PointerEvent) => {
    const {canvas,enabled,begin} = this.rig
    if (event.pointerType!=='touch' || !enabled()) return
    if (event.target!==canvas) {
      this.outside.add(event.pointerId)
      return
    }
    this.consume(event)
    // A marker, joystick, menu or other map overlay already owns the press.
    if (this.outside.size || this.fingers.size>=2 || this.gesture==='finished' || this.gesture==='editing') return
    canvas.setPointerCapture(event.pointerId)
    this.fingers.set(event.pointerId,event)
    if (this.fingers.size===1) {
      this.height=Math.max(1,canvas.getBoundingClientRect().height)
      this.first=event
      this.gesture='tap'
      begin()
    } else this.gesture='pair'
  }
  private onMove = (event:PointerEvent) => {
    const prev=this.fingers.get(event.pointerId), first=this.first
    if (!prev || !first) return
    this.consume(event)
    const rig=this.rig
    if (!rig.enabled()) { this.reset(); return }
    this.fingers.set(event.pointerId,event)
    if (this.gesture==='finished') return
    if (this.gesture==='tap') {
      if (distance(first,event)<5) return
      this.gesture=rig.editing()?'editing':'pan'
      if (this.gesture==='editing') rig.down(first)
    }
    if (this.gesture==='editing') { rig.move(event);return }
    const {camera,controls}=rig, target=controls.target
    const offset=this.offset.copy(camera.position).sub(target)
    const polar=this.spherical.setFromVector3(offset)
    const dx=event.clientX-prev.clientX, dy=event.clientY-prev.clientY
    if (this.gesture==='pair') {
      const other=this.fingers.get(first.pointerId===event.pointerId
        ? [...this.fingers.keys()][1] : first.pointerId)
      if (!other) return
      const before=distance(prev,other), after=distance(event,other)
      if (Math.min(before,after)>16) {
        polar.radius=MathUtils.clamp(polar.radius*before/after,controls.minDistance,controls.maxDistance)
        polar.theta+=angle(other,event)-angle(other,prev)
      }
      polar.phi=MathUtils.clamp(polar.phi+dy*Math.PI*.5/this.height,.00001,controls.maxPolarAngle)
      camera.position.copy(target).add(offset.setFromSpherical(polar))
    } else {
      const scale=2*polar.radius*Math.tan(MathUtils.degToRad(camera.fov)/2)/this.height
      const sin=Math.sin(polar.theta),cos=Math.cos(polar.theta)
      const edge=rig.edge()
      const x=MathUtils.clamp(target.x+(-dx*cos-dy*sin)*scale,-edge,edge)
      const z=MathUtils.clamp(target.z+(dx*sin-dy*cos)*scale,-edge,edge)
      const y=rig.floor(x,z)
      if (!Number.isFinite(x+y+z)) return
      this.shift.set(x,y,z).sub(target)
      target.add(this.shift);camera.position.add(this.shift)
    }
    controls.update()
    rig.invalidate()
  }
  private onEnd = (event:PointerEvent) => {
    this.outside.delete(event.pointerId)
    if (!this.fingers.has(event.pointerId)) return
    this.consume(event)
    if (event.type==='pointercancel' || !this.rig.enabled()) { this.reset();return }
    this.fingers.delete(event.pointerId)
    if (this.gesture==='tap' && this.first && distance(this.first,event)<5) {
      this.rig.down(this.first)
      this.rig.up(event)
    } else if (this.gesture==='editing') this.rig.up(event)
    // Lifting just one finger must not create a map click or an accidental pan.
    if (this.fingers.size) this.gesture='finished'
    else this.finish()
  }
  private onLost = (event:PointerEvent) => {
    if (this.fingers.has(event.pointerId)) this.reset()
  }
  private finish() {
    this.gesture='tap';this.first=null
    this.rig.end()
  }
  reset = () => {
    this.outside.clear()
    if (!this.first) return
    const ids=Array.from(this.fingers.keys())
    this.fingers.clear()
    this.rig.cancel()
    this.finish()
    for (const id of ids) if (this.rig.canvas.hasPointerCapture(id)) this.rig.canvas.releasePointerCapture(id)
  }
  dispose() {
    this.reset()
    document.removeEventListener('pointerdown',this.onStart,true)
    document.removeEventListener('pointerup',this.onEnd,true)
    document.removeEventListener('pointercancel',this.onEnd,true)
    this.rig.canvas.removeEventListener('pointermove',this.onMove,true)
    this.rig.canvas.removeEventListener('lostpointercapture',this.onLost)
    window.removeEventListener('blur',this.reset)
  }
}
