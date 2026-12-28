import * as THREE from 'three'
import { setupBootstrapSampling } from './TrenchColorBootstrap'
import type { BootstrapView, TrenchColorBootstrap } from './TrenchColorBootstrap'

export interface SourceMip { url:string; width:number; height:number; sha256?:string; bytes?:number }
export interface SourceImage extends SourceMip {
  role: string
  previewUrl?: string; previewWidth?: number; previewHeight?: number
  levels?:SourceMip[]
}
export interface TextureDemand { priority: number; full: boolean; pixels?:number; colorId?:string }
type Level = 'preview' | 'full'
type Role = 'map' | 'normalMap'
interface Binding {
  material:THREE.MeshStandardMaterial;role:Role;uv:number[];uvKey:string;enabled:boolean
  fallback?:BootstrapView;region?:THREE.Vector4;usingFallback?:boolean
}
interface Entry {
  key: string; id: string; level: Level; bytes: number; touched: number
  state: 'loading' | 'ready' | 'resident'; controller: AbortController
  image:SourceMip
  texture?: THREE.Texture; variants: Map<string, THREE.Texture>
}
export interface ResidencyOptions {
  fullBudgetBytes?: number; previewBudgetBytes?: number; maxConcurrent?: number
  load?: (url: string, signal: AbortSignal) => Promise<THREE.Texture>
  now?: () => number; idleMs?: number
  maxDimension?:number; normalMaxDimension?:number; uploadBytes?:number; settleMs?:number
  bootstrap?:TrenchColorBootstrap
}
export interface TextureLimits { maxDimension?:number; normalMaxDimension?:number; uploadBytes?:number }

/** Estimates are conservative RGBA8+mipmap reservations, not a hardware VRAM API.
 * A bounded decode queue, frame uploads, shared Sources and real eviction cover
 * both CPU pixel memory and GPU residency. Display tiers do not modify native files. */
export class SourceTextureResidency {
  readonly stats = { fullBytes: 0, previewBytes: 0, bootstrapBytes:0, bootstrapTiles:0, pending: 0, resident: 0, failed: 0, uploads: 0, frameUploadBytes:0, peakUploadBytes:0, largestDimension:0 }
  albedoRevision=0
  fullBudget: number
  previewBudget: number
  private entries = new Map<string, Entry>()
  private bindings = new Map<string, Binding[]>()
  private colorBindings=new Map<THREE.MeshStandardMaterial,{id:string;binding:Binding}>()
  private residentDetails=new Map<string,Entry>()
  private bootstrap?:TrenchColorBootstrap
  private admitted = new Map<string,SourceMip>()
  private levels=new Map<string,SourceMip[]>()
  private failures = new Map<string, number>()
  private disposed = false
  private wake: () => void = () => {}
  private timer: ReturnType<typeof setTimeout> | undefined
  private now: () => number
  private loader: (url: string, signal: AbortSignal) => Promise<THREE.Texture>
  private maxConcurrent: number
  private idleMs: number
  private maxDimension:number
  private normalMaxDimension:number
  private uploadBytes:number
  private settleMs:number
  private lastViewChange=-Infinity
  private refineAt=Infinity
  private abort = () => this.dispose()

  constructor(private images: Record<string, SourceImage>, private signal: AbortSignal, options: ResidencyOptions = {}) {
    this.fullBudget = options.fullBudgetBytes ?? 256 * 1024 ** 2
    this.previewBudget = options.previewBudgetBytes ?? 96 * 1024 ** 2
    this.bootstrap=options.bootstrap
    this.stats.bootstrapBytes=this.stats.previewBytes=this.bootstrap?.bytes??0
    this.stats.bootstrapTiles=this.bootstrap?.count??0
    this.maxConcurrent = options.maxConcurrent ?? 2
    this.now = options.now ?? Date.now; this.idleMs = options.idleMs ?? 2500
    this.maxDimension=options.maxDimension??1024;this.normalMaxDimension=options.normalMaxDimension??512
    this.uploadBytes=options.uploadBytes??8*1024**2;this.settleMs=options.settleMs??350
    for(const [id,image] of Object.entries(images))this.levels.set(id,[...(image.levels??[image])].sort((a,b)=>Math.max(a.width,a.height)-Math.max(b.width,b.height)))
    this.loader = options.load ?? loadSourceImage
    signal.addEventListener('abort', this.abort, { once: true })
  }

  register(material: THREE.MeshStandardMaterial, role: Role, id: string, uv: number[]): void {
    if (!this.images[id]) throw new Error('源贴图引用无效')
    const values = this.bindings.get(id) ?? []
    const binding:Binding={material,role,uv,uvKey:uv.join(','),enabled:true}
    if(role==='map'){
      binding.fallback=this.bootstrap?.view(id,uv)
      if(binding.fallback)binding.region=setupBootstrapSampling(material)
      this.colorBindings.set(material,{id,binding})
    }
    values.push(binding);this.bindings.set(id, values);this.attach(id)
  }

  setColorEnabled(material:THREE.MeshStandardMaterial,enabled:boolean):void {
    const found=this.colorBindings.get(material)
    if(found&&found.binding.enabled!==enabled){found.binding.enabled=enabled;this.attach(found.id)}
  }

  get permanentColor(){return Boolean(this.bootstrap)}
  hasRefinedColor(id:string):boolean {
    return this.residentDetails.has(id)||this.entries.get(id+':preview')?.state==='resident'
  }

  setBudgets(fullBytes:number,previewBytes:number,limits:TextureLimits={}):void {
    const max=limits.maxDimension??this.maxDimension,normalMax=limits.normalMaxDimension??this.normalMaxDimension,upload=limits.uploadBytes??this.uploadBytes
    if(this.fullBudget===fullBytes&&this.previewBudget===previewBytes&&max===this.maxDimension&&normalMax===this.normalMaxDimension&&upload===this.uploadBytes)return
    this.fullBudget=Math.max(0,fullBytes);this.previewBudget=Math.max(0,previewBytes)
    this.maxDimension=max;this.normalMaxDimension=normalMax;this.uploadBytes=upload
    for(const entry of [...this.entries.values()])if(entry.level==='full'&&(Math.max(entry.image.width,entry.image.height)>(this.images[entry.id].role==='normal'?normalMax:max)||entry.bytes>upload))this.remove(entry)
    for(const level of ['full','preview'] as const){
      const budget=level==='full'?this.fullBudget:this.previewBudget
      for(const entry of [...this.entries.values()].filter(e=>e.level===level).sort((a,b)=>a.touched-b.touched)){
        if(this.bytes(level)<=budget)break
        this.remove(entry)
      }
    }
  }

  private cost(id: string, level: Level, image?:SourceMip): number {
    if(image)return Math.ceil(image.width*image.height*4*4/3)
    const t = this.images[id], w = level === 'full' ? t.width : t.previewWidth ?? Math.min(128, t.width)
    const h = level === 'full' ? t.height : t.previewHeight ?? Math.min(128, t.height)
    return Math.ceil(w * h * 4 * 4 / 3)
  }

  private bytes(level: Level): number {
    return level==='full'?this.stats.fullBytes:this.stats.previewBytes
  }

  private key(id:string,level:Level,image?:SourceMip):string {
    return level==='preview'?id+':preview':id+':detail:'+image?.url
  }

  private isAlbedo(id:string){return this.images[id].role==='albedo'}

  private detail(id:string,demand:TextureDemand,remaining:number,now:number):SourceMip|undefined {
    const normal=this.images[id].role==='normal',cap=normal?this.normalMaxDimension:this.maxDimension
    const levels=this.levels.get(id)!.filter(image=>Math.max(image.width,image.height)<=cap&&this.cost(id,'full',image)<=this.uploadBytes)
    if(!levels.length)return
    const required=demand.pixels===undefined?cap:Math.max(1,demand.pixels*(normal?.65:1.25))
    let selected=levels.find(image=>Math.max(image.width,image.height)>=required)??levels[levels.length-1]
    const current=this.residentDetails.get(id)?.image,prior=current&&levels.find(image=>image.url===current.url)
    if(prior&&demand.pixels!==undefined){
      const size=Math.max(selected.width,selected.height),oldSize=Math.max(prior.width,prior.height)
      if(size>oldSize&&required<oldSize*1.2||size<oldSize&&required>size*.8)selected=prior
    }
    if(Math.max(selected.width,selected.height)>1024&&selected.url!==current?.url&&now-this.lastViewChange<this.settleMs){
      this.refineAt=Math.min(this.refineAt,this.lastViewChange+this.settleMs)
      selected=[...levels].reverse().find(image=>Math.max(image.width,image.height)<=1024)??levels[0]
    }
    const index=levels.indexOf(selected)
    for(let i=index;i>=0;i--)if(this.cost(id,'full',levels[i])<=remaining)return levels[i]
  }

  /** At most one full upload, or four small uploads, in a rendered frame. */
  update(wanted: Map<string, TextureDemand>, upload: (texture: THREE.Texture) => void, invalidate: () => void, viewChanged=false): boolean {
    if (this.disposed || this.signal.aborted) return false
    this.wake = invalidate
    const now = this.now()
    const priority=(a:string,b:string,delta:number)=> (this.bootstrap?Number(this.isAlbedo(b))-Number(this.isAlbedo(a)):0)||delta
    const ordered = [...wanted].filter(([id])=>this.images[id]).sort((a,b)=>priority(a[0],b[0],b[1].priority-a[1].priority))
    if(viewChanged)this.lastViewChange=now
    this.refineAt=Infinity;this.stats.frameUploadBytes=0
    this.admitted.clear(); let reserved = 0
    for (const [id, demand] of ordered) if (demand.full) {
      const image=this.detail(id,demand,this.fullBudget-reserved,now)
      if(image){this.admitted.set(id,image);reserved+=this.cost(id,'full',image)}
    }
    for (const entry of [...this.entries.values()]) {
      const desired = wanted.has(entry.id) && (entry.level === 'preview' || this.admitted.get(entry.id)?.url===entry.image.url ||
        this.admitted.has(entry.id)&&this.residentDetails.get(entry.id)===entry)
      if (desired) entry.touched = now
      else if (entry.state !== 'resident' || (now - entry.touched >= this.idleMs && !(entry.level==='preview'&&this.bootstrap?.has(entry.id)))) this.remove(entry)
    }
    const ready = [...this.entries.values()].filter(e => e.state === 'ready' && wanted.has(e.id))
      .sort((a, b) => priority(a.id,b.id,(wanted.get(b.id)?.priority ?? 0) - (wanted.get(a.id)?.priority ?? 0)))
    let uploaded = 0, fullUploaded = false
    for (const entry of ready) {
      if (uploaded >= 4 || fullUploaded || entry.level === 'full' && uploaded) break
      if (entry.level === 'full' && (this.admitted.get(entry.id)?.url!==entry.image.url||entry.bytes>this.uploadBytes)) continue
      try {
        // Texture.clone marks its shared Source dirty. Make all UV views
        // before initTexture so rendering them cannot upload the bitmap again.
        this.prepareViews(entry)
        upload(entry.texture!)
        entry.state = 'resident'; entry.touched = now
        if(entry.level==='full'){
          const previous=this.residentDetails.get(entry.id)
          this.residentDetails.set(entry.id,entry)
          if(previous)this.remove(previous)
        }
        if(this.isAlbedo(entry.id))this.albedoRevision++
        this.attach(entry.id)
        uploaded++; this.stats.uploads++; fullUploaded = entry.level === 'full'
        this.stats.frameUploadBytes+=entry.bytes;this.stats.peakUploadBytes=Math.max(this.stats.peakUploadBytes,this.stats.frameUploadBytes)
        this.stats.largestDimension=Math.max(this.stats.largestDimension,entry.image.width,entry.image.height)
        this.failures.delete(entry.key)
      } catch (error) {
        this.remove(entry); this.failures.set(entry.key, now)
        console.warn('源贴图上传失败，保留可用源 mip', this.images[entry.id].url, error)
      }
    }
    const candidates: { id: string; level: Level; priority: number }[] = []
    for (const [id, demand] of ordered) {
      const detail=this.admitted.get(id), preview=this.entries.get(id+':preview')
      const backed=Boolean(this.bootstrap&&(this.bootstrap.has(id)||!this.isAlbedo(id)))
      if (!preview && (!backed || this.isAlbedo(id)&&!detail&&(demand.pixels??Infinity)>=46)) candidates.push({ id, level: 'preview', priority: demand.priority * 2 })
      const waitingForColor=this.bootstrap&&demand.colorId&&this.admitted.has(demand.colorId)&&!this.hasRefinedColor(demand.colorId)
      if (detail && (backed || preview?.state === 'resident') && !waitingForColor && !this.entries.has(this.key(id,'full',detail))) {
        candidates.push({ id, level: 'full', priority: demand.priority })
      }
    }
    candidates.sort((a, b) => priority(a.id,b.id,b.priority - a.priority))
    for (const candidate of candidates) {
      if (this.stats.pending >= this.maxConcurrent) break
      const image=candidate.level==='full'?this.admitted.get(candidate.id):undefined
      const key=this.key(candidate.id,candidate.level,image)
      if (now - (this.failures.get(key) ?? -Infinity) < 30000) continue
      const budget = candidate.level === 'full' ? this.fullBudget : this.previewBudget
      const cost = this.cost(candidate.id, candidate.level,image)
      if (cost > budget) continue
      if(this.bytes(candidate.level)+cost>budget){
        for (const old of [...this.entries.values()].filter(e => e.level === candidate.level &&
          (e.level === 'full' ? !this.admitted.has(e.id) : !wanted.has(e.id))).sort((a, b) => a.touched - b.touched)) {
          if (this.bytes(candidate.level) + cost <= budget) break
          this.remove(old)
        }
        const previous=this.residentDetails.get(candidate.id)
        // A smaller tier can replace a large one under pressure. Avoid cycling
        // upgrades that do not fit beside the currently sampled detail image.
        if(image&&previous&&cost<previous.bytes&&this.bytes('full')+cost>budget)this.remove(previous)
      }
      if (this.bytes(candidate.level) + cost <= budget) this.start(candidate.id, candidate.level)
    }
    this.stats.resident = [...this.entries.values()].filter(e => e.state === 'resident').length
    this.stats.failed = this.failures.size
    if (this.timer) clearTimeout(this.timer)
    let nextWake=this.refineAt
    for(const entry of this.entries.values())if(entry.level==='full'?!this.admitted.has(entry.id):!wanted.has(entry.id)&&!this.bootstrap?.has(entry.id))nextWake=Math.min(nextWake,entry.touched+this.idleMs)
    if (Number.isFinite(nextWake)) this.timer = setTimeout(invalidate, Math.max(1,nextWake-now))
    return [...this.entries.values()].some(e => e.state === 'ready' && wanted.has(e.id))
  }

  private start(id: string, level: Level): void {
    const info = this.images[id], key = this.key(id,level,level==='full'?this.admitted.get(id):undefined)
    // A missing preview is not permission to silently load a multi-megabyte
    // native image as an overview texture. Rebuild the source mip metadata.
    if (level === 'preview' && !info.previewUrl) {
      this.failures.set(key, this.now()); return
    }
    const image=level==='full'?this.admitted.get(id):{url:info.previewUrl!,width:info.previewWidth??Math.min(128,info.width),height:info.previewHeight??Math.min(128,info.height)}
    if(!image)return
    const entry: Entry = { id, key, level, image, bytes: this.cost(id, level,image), touched: this.now(),
      state: 'loading', controller: new AbortController(), variants: new Map() }
    this.entries.set(key, entry); this.stats.pending++
    if(level==='full')this.stats.fullBytes+=entry.bytes;else this.stats.previewBytes+=entry.bytes
    const url = image.url
    void this.loader('/scene/trench/' + url, entry.controller.signal).then(texture => {
      if (this.disposed || entry.controller.signal.aborted || this.entries.get(key) !== entry) { releaseTexture(texture); return }
      texture.flipY = false; texture.wrapS = texture.wrapT = THREE.RepeatWrapping
      texture.colorSpace = info.role === 'albedo' ? THREE.SRGBColorSpace : THREE.NoColorSpace
      texture.anisotropy = 4; texture.needsUpdate = true
      entry.texture = texture; entry.state = 'ready'
    }).catch(error => {
      if (!this.disposed && !entry.controller.signal.aborted) {
        this.failures.set(key, this.now()); console.warn('源贴图读取失败', url, error)
      }
      if (this.entries.get(key) === entry) this.remove(entry)
    }).finally(() => { this.stats.pending--; if (!this.disposed) this.wake() })
  }

  private attach(id: string): void {
    const full = this.residentDetails.get(id), preview = this.entries.get(id + ':preview')
    const entry = full ?? (preview?.state === 'resident' ? preview : undefined)
    for (const binding of this.bindings.get(id) ?? []) {
      const detail=binding.enabled?entry?.variants.get(binding.uvKey):undefined
      const fallback=binding.enabled&&!detail?binding.fallback:undefined
      const view=detail??fallback?.texture??null
      if(binding.region&&binding.usingFallback!==Boolean(fallback)){
        binding.usingFallback=Boolean(fallback)
        if(fallback)binding.region.copy(fallback.region);else binding.region.set(0,0,0,0)
      }
      if (binding.material[binding.role] !== view) { const hadMap=Boolean(binding.material[binding.role]);binding.material[binding.role] = view;if(hadMap!==Boolean(view))binding.material.needsUpdate = true }
    }
  }

  private prepareViews(entry: Entry): void {
    for (const binding of this.bindings.get(entry.id) ?? []) {
      const key = binding.uvKey
      if (entry.variants.has(key)) continue
      const view = entry.texture!.clone()
      view.repeat.set(binding.uv[0], binding.uv[1]); view.offset.set(binding.uv[2], binding.uv[3]); view.updateMatrix()
      entry.variants.set(key, view)
    }
  }

  private remove(entry: Entry): void {
    if (this.entries.get(entry.key) !== entry) return
    this.entries.delete(entry.key); entry.controller.abort()
    if(entry.level==='full')this.stats.fullBytes-=entry.bytes;else this.stats.previewBytes-=entry.bytes
    if(this.residentDetails.get(entry.id)===entry)this.residentDetails.delete(entry.id)
    if(entry.state==='resident'&&this.isAlbedo(entry.id))this.albedoRevision++
    this.attach(entry.id)
    entry.variants.forEach(texture => texture.dispose()); entry.variants.clear()
    if (entry.texture) releaseTexture(entry.texture)
  }

  get textures(): THREE.Texture[] { return [...this.entries.values()].flatMap(e => e.texture ? [e.texture, ...e.variants.values()] : []) }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true; this.signal.removeEventListener('abort', this.abort)
    if (this.timer) clearTimeout(this.timer)
    this.admitted.clear()
    for (const entry of [...this.entries.values()]) this.remove(entry)
    for(const values of this.bindings.values())for(const binding of values)binding.material[binding.role]=null
    this.bindings.clear();this.colorBindings.clear();this.residentDetails.clear();this.failures.clear();this.levels.clear()
    this.bootstrap?.dispose();this.bootstrap=undefined
    this.stats.fullBytes = this.stats.previewBytes = this.stats.bootstrapBytes = this.stats.bootstrapTiles = this.stats.resident = 0
  }
}

export function releaseTexture(texture: THREE.Texture): void {
  texture.dispose()
  const image = texture.image as { close?: () => void } | null
  image?.close?.(); texture.source.data = null
}

export async function loadSourceImage(url: string, signal: AbortSignal, flipImage = false, resizeTo?: number): Promise<THREE.Texture> {
  if (typeof createImageBitmap === 'function') {
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(`源贴图读取失败 (${response.status})`)
    const image = await createImageBitmap(await response.blob(), {
      premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: flipImage ? 'flipY' : 'none',
      ...(resizeTo ? {resizeWidth:resizeTo,resizeHeight:resizeTo,resizeQuality:'high' as const}:{}),
    })
    if (signal.aborted) { image.close(); throw new DOMException('Aborted', 'AbortError') }
    const texture = new THREE.Texture(image); texture.flipY = false; return texture
  }
  const texture = await new THREE.TextureLoader().loadAsync(url)
  if (signal.aborted) { releaseTexture(texture); throw new DOMException('Aborted', 'AbortError') }
  return texture
}
