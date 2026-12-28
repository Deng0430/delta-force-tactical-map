import type { GraphicsDiagnostic } from './GraphicsDiagnostics'

const N = 360
const fields = ['frameIntervalMs','frameMs','sceneUpdateMs','overlayUpdateMs','renderSubmitMs'] as const

/** Opt-in, last few seconds of consecutive interaction. No UI updates or
 * sorting in the draw loop; idle gaps are not mixed in as slow frames. */
export class FrameSamples {
  private readonly values = fields.map(()=>new Float32Array(N))
  private index = 0
  private count = 0

  add(diagnostic:GraphicsDiagnostic):void{
    const interval=diagnostic.frameIntervalMs
    if(interval===undefined||!Number.isFinite(interval)||interval<=0)return
    fields.forEach((field,column)=>{this.values[column][this.index]=diagnostic[field]??0})
    this.index=(this.index+1)%N;this.count=Math.min(N,this.count+1)
  }

  summary(){
    const out:Record<string,unknown>={samples:this.count}
    if(!this.count)return out
    for(const [i,name] of fields.entries()){
      const sorted=this.values[i].slice(0,this.count).sort()
      const p=(n:number)=>Math.round(sorted[Math.ceil(n*this.count)-1]*100)/100
      out[name]={p50:p(.5),p95:p(.95),p99:p(.99),...(i===0?{over50ms:sorted.filter(x=>x>50).length}:{})}
    }
    return out
  }
}
