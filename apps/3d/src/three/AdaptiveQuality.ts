export type QualityMode='auto' | 'light' | 'balanced' | 'sharp'
const PROFILES=[
  {name:'流畅',pixels:750000,dpr:1,sharp:false,smallTextures:true,budget:{instances:24,triangles:60000,distance:55}},
  {name:'均衡',pixels:1300000,dpr:1.25,sharp:false,smallTextures:false,budget:{instances:48,triangles:120000,distance:85}},
  {name:'清晰',pixels:2300000,dpr:2,sharp:true,smallTextures:false,budget:{instances:64,triangles:180000,distance:105}},
] as const

/** Measures consecutive rendered frames only; never creates a timer or a frame.
 * Fast downgrade, slow upgrade and cooldown avoid oscillation at LOD thresholds. */
export class AdaptiveQuality {
  private level=1
  private previous=0
  private total=0
  private samples=0
  private stable=0
  private changedAt=0
  mode: QualityMode
  constructor(mode: QualityMode,private changed: ()=>void) {
    const nav=typeof navigator==='undefined'?undefined:navigator as Navigator & {deviceMemory?:number}
    if (nav && (nav.deviceMemory && nav.deviceMemory<=4 || nav.hardwareConcurrency && nav.hardwareConcurrency<=4)) this.level=0
    this.mode=mode
    if (mode!=='auto') this.level=mode==='light'?0:mode==='sharp'?2:1
  }
  get profile() { return PROFILES[this.level] }
  setMode(mode: QualityMode): void {
    if (this.mode===mode) return
    this.mode=mode;this.previous=0;this.samples=0;this.total=0;this.stable=0
    if (mode!=='auto') this.level=mode==='light'?0:mode==='sharp'?2:1
    this.changed()
  }
  observe(now: number): void {
    if (this.mode!=='auto') return
    const gap=now-this.previous;this.previous=now
    // Idle/hidden/loading gaps are not evidence that the renderer is slow.
    if (gap<4 || gap>160) { this.samples=0;this.total=0;return }
    this.total+=gap;this.samples++
    if (this.samples<40) return
    const average=this.total/this.samples;this.samples=0;this.total=0
    if (now-this.changedAt<3000) return
    if (average>24 && this.level>0) { this.level--;this.stable=0 }
    else if (average<18.5 && this.level<2) {
      if (++this.stable<6) return
      this.level++;this.stable=0
    } else { this.stable=0;return }
    this.changedAt=now;this.changed()
  }
}
