export type QualityMode='auto' | 'light' | 'balanced' | 'sharp' | 'source'
const PROFILES=[
  {name:'流畅',pixels:750000,dpr:1,sharp:false,smallTextures:true,budget:{instances:24,triangles:60000,distance:55},source:{triangles:3000000,fullBytes:96*1024**2,previewBytes:64*1024**2,geometryBytes:128*1024**2,textureMaxSize:1024,normalMaxSize:256,textureUploadBytes:8*1024**2}},
  {name:'均衡',pixels:1300000,dpr:1.25,sharp:false,smallTextures:false,budget:{instances:48,triangles:120000,distance:85},source:{triangles:3000000,fullBytes:128*1024**2,previewBytes:64*1024**2,geometryBytes:128*1024**2,textureMaxSize:1024,normalMaxSize:512,textureUploadBytes:8*1024**2}},
  {name:'清晰',pixels:1600000,dpr:1.5,sharp:true,smallTextures:false,budget:{instances:64,triangles:180000,distance:105},source:{triangles:4000000,fullBytes:192*1024**2,previewBytes:64*1024**2,geometryBytes:128*1024**2,textureMaxSize:2048,normalMaxSize:1024,textureUploadBytes:24*1024**2}},
] as const
export interface SourceSceneBudget { triangles:number; fullBytes:number; previewBytes:number; geometryBytes:number; textureMaxSize?:number; normalMaxSize?:number; textureUploadBytes?:number }
export const INITIAL_SOURCE_BUDGET:SourceSceneBudget=PROFILES[0].source
const PHONE_PROFILES = [
  { ...PROFILES[0], pixels:420000, dpr:1.15, fps:30, texture:1024 },
  { ...PROFILES[1], pixels:760000, dpr:1.6, fps:45, texture:1536 },
  { ...PROFILES[2], pixels:1250000, dpr:2, fps:60, texture:3072 },
] as const
export function limitedDevice(nav: {deviceMemory?:number;hardwareConcurrency?:number} = navigator) {
  return Boolean(nav.deviceMemory && nav.deviceMemory<=4 || nav.hardwareConcurrency && nav.hardwareConcurrency<=4)
}

/** Measures consecutive rendered frames only; never creates a timer or a frame.
 * Fast downgrade, slow upgrade and cooldown avoid oscillation at LOD thresholds. */
export class AdaptiveQuality {
  private level=0
  private previous=0
  private total=0
  private samples=0
  private stable=0
  private changedAt=0
  private ceiling=1
  mode: QualityMode
  private readonly phone:boolean
  private readonly limited:boolean
  constructor(mode: QualityMode,private changed: ()=>void,phone=false) {
    const nav=typeof navigator==='undefined'?undefined:navigator as Navigator & {deviceMemory?:number}
    this.phone=phone
    this.limited=Boolean(phone && nav && limitedDevice(nav))
    if (this.limited) this.ceiling=0
    if (phone && !this.limited && mode==='auto') this.level=1
    this.mode=mode
    if (mode!=='auto') this.level=mode==='light'?0:mode==='sharp'||mode==='source'?2:1
  }
  get profile() { return this.phone ? PHONE_PROFILES[this.level] : PROFILES[this.level] }
  get frameInterval() { return this.phone ? 1000/PHONE_PROFILES[this.level].fps : 0 }
  get textureLimit() { return this.phone ? Math.min(PHONE_PROFILES[this.level].texture,this.limited ? 1536 : Infinity) : Infinity }
  get safetyLimited(){return this.mode==='auto'?this.ceiling<1:this.level<(this.mode==='light'?0:this.mode==='balanced'?1:2)}
  setMode(mode: QualityMode): void {
    if (this.mode===mode) return
    this.mode=mode;this.previous=0;this.samples=0;this.total=0;this.stable=0;this.ceiling=1;this.changedAt=0
    this.level=mode==='auto'||mode==='light'?0:mode==='sharp'||mode==='source'?2:1
    if (this.limited) this.ceiling=0
    else if(this.phone && mode==='auto') this.level=1
    this.changed()
  }
  observe(now: number, continuous=true,workMs=0): void {
    const gap=now-this.previous;this.previous=now
    // Idle/hidden/loading gaps are not evidence that the renderer is slow.
    if (!continuous || gap<4) { this.samples=0;this.total=0;return }
    // Consecutive >160ms frames are overload, not idle gaps.
    const cost=workMs>0?Math.max(workMs,gap<1000?gap:0):gap
    if(cost>80 && this.level>0 && now-this.changedAt>=3000){this.level--;this.ceiling=Math.min(this.ceiling,this.level);this.changedAt=now;this.samples=0;this.total=0;this.stable=0;this.changed();return}
    this.total+=cost;this.samples++
    if (this.samples<40) return
    const average=this.total/this.samples;this.samples=0;this.total=0
    if (now-this.changedAt<3000) return
    if (average>Math.max(this.mode==='auto'?24:32,this.frameInterval*1.25) && this.level>0) { this.level--;this.ceiling=Math.min(this.ceiling,this.level);this.stable=0 }
    else if (this.mode==='auto'&&average<18.5 && this.level<this.ceiling) {
      if (++this.stable<6) return
      this.level++;this.stable=0
    } else { this.stable=0;return }
    this.changedAt=now;this.changed()
  }
}
