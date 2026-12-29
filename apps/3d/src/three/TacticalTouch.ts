import { MathUtils, Spherical, Vector3, type PerspectiveCamera } from 'three'
import type { TacticalOrbitControls } from './TacticalOrbitControls'

interface TouchRig {
  camera: PerspectiveCamera
  controls: TacticalOrbitControls
  canvas: HTMLCanvasElement
  enabled(): boolean
  editing(): boolean
  /** Only non-draggable map labels may share a gesture with the camera. */
  markerTap?(event:PointerEvent): (() => void) | null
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
const MIN_SPAN = 20
type Pair = {
  a:number; b:number; yA:number; yB:number
  angle:number; span:number; initial:Spherical
}

/** Own the complete touch sequence. Defer the map press until we know whether
 * this is a drawing/tap or the start of a two-finger camera gesture. */
export class TacticalTouch {
  private readonly rig: TouchRig
  private readonly fingers = new Map<number,PointerEvent>()
  private first: PointerEvent | null = null
  private markerTap: (() => void) | null = null
  private pair: Pair | null = null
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
    const markerTap=event.target===canvas || this.rig.editing() ? null : this.rig.markerTap?.(event)
    if (event.target!==canvas && !markerTap) {
      this.outside.add(event.pointerId)
      return
    }
    this.consume(event)
    // A draggable marker, menu or active edit retains ownership.
    if (this.outside.size || this.fingers.size>=2 || this.gesture==='editing') return
    canvas.setPointerCapture(event.pointerId)
    this.fingers.set(event.pointerId,event)
    if (this.fingers.size===1) {
      this.height=Math.max(1,canvas.getBoundingClientRect().height)
      this.first=event
      this.markerTap=markerTap ?? null
      this.gesture='tap'
      begin()
    } else {
      this.gesture='pair'
      this.markerTap=null
      this.startPair()
    }
  }
  private startPair() {
    const [a,b]=this.fingers.values()
    const {camera,controls}=this.rig
    this.pair={
      a:a.pointerId,b:b.pointerId,yA:a.clientY,yB:b.clientY,angle:angle(a,b),span:distance(a,b),
      initial:new Spherical().setFromVector3(this.offset.copy(camera.position).sub(controls.target)),
    }
  }
  private movePair() {
    const pair=this.pair
    if (!pair) return
    const a=this.fingers.get(pair.a),b=this.fingers.get(pair.b)
    if (!a || !b) return
    const span=distance(a,b)
    // When fingers meet, the line between them can flip by 180 degrees.
    // Resume from the last stable pose once they separate.
    if (span<MIN_SPAN || pair.span<MIN_SPAN) { this.startPair(); return }
    const {camera,controls}=this.rig
    const polar=this.spherical.copy(pair.initial)
    // Measure the whole chord from one pose, not two successive per-finger
    // deltas. In particular, a twist at the top-down limit must not tilt.
    const twist=angle(a,b)-pair.angle
    const turn=Math.atan2(Math.sin(twist),Math.cos(twist))
    if (Math.abs(turn)>.018) polar.theta+=turn
    if (Math.abs(span-pair.span)>Math.max(2,pair.span*.02))
      polar.radius=MathUtils.clamp(polar.radius*pair.span/span,controls.minDistance,controls.maxDistance)
    // Tilt only by the vertical travel shared by both fingers. A pivot around
    // one stationary thumb or opposing fingers contributes no pitch.
    const dyA=a.clientY-pair.yA,dyB=b.clientY-pair.yB
    if (Math.min(Math.abs(dyA),Math.abs(dyB))>=3) {
      if (dyA*dyB>0) {
        const common=Math.sign(dyA)*Math.min(Math.abs(dyA),Math.abs(dyB))
        polar.phi=MathUtils.clamp(polar.phi+common*Math.PI/this.height,.00001,controls.maxPolarAngle)
        pair.initial.phi=polar.phi
      }
      pair.yA=a.clientY;pair.yB=b.clientY
    }
    camera.position.copy(controls.target).add(this.offset.setFromSpherical(polar))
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
    if (this.gesture==='pair') this.movePair()
    else {
      const polar=this.spherical.setFromVector3(this.offset.copy(camera.position).sub(target))
      const dx=event.clientX-prev.clientX, dy=event.clientY-prev.clientY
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
      if (this.markerTap) this.markerTap()
      else {
        this.rig.down(this.first)
        this.rig.up(event)
      }
    } else if (this.gesture==='editing') this.rig.up(event)
    // Lifting just one finger must not create a map click or an accidental pan.
    if (this.fingers.size) { this.gesture='finished';this.pair=null }
    else this.finish()
  }
  private onLost = (event:PointerEvent) => {
    if (this.fingers.has(event.pointerId)) this.reset()
  }
  private finish() {
    this.gesture='tap';this.first=null;this.pair=null;this.markerTap=null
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
