const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..'),tick=()=>new Promise(resolve=>setImmediate(resolve))
async function main(){
  const {build}=await import('rolldown'),THREE=await import('three')
  const out=path.join(root,'tmp/tests-streaming');fs.mkdirSync(out,{recursive:true})
  for(const name of ['SourceTextureResidency','MapRendererLifecycle'])await build({input:path.join(root,`src/three/${name}.ts`),external:['three'],output:{file:path.join(out,`${name}.mjs`),format:'esm'},logLevel:'silent'})
  const {SourceTextureResidency}=await import(pathToFileURL(path.join(out,'SourceTextureResidency.mjs')).href)
  const images=Object.fromEntries(Array.from({length:12},(_,i)=>[String(i),{url:`native/${i}.png`,width:256,height:256,role:i%2?'normal':'albedo',previewUrl:`previews/${i}.png`,previewWidth:32,previewHeight:32}]))
  const cost=Math.ceil(256*256*4*4/3),small=Math.ceil(32*32*4*4/3)
  let now=0,active=0,peak=0,closed=0,wakes=0
  const queue=[],requests=[],uploaded=[]
  const pool=new SourceTextureResidency(images,new AbortController().signal,{fullBudgetBytes:cost*2,previewBudgetBytes:small*12,maxConcurrent:2,idleMs:10,now:()=>now,
    load:(url,signal)=>new Promise(resolve=>{requests.push(url);active++;peak=Math.max(peak,active);queue.push({url,signal,finish:()=>{active--;const t=new THREE.Texture({close:()=>closed++});resolve(t)}})})})
  const a=new THREE.MeshStandardMaterial(),b=new THREE.MeshStandardMaterial()
  pool.register(a,'map','0',[1,1,0,0]);pool.register(b,'map','0',[2,2,.1,.2])
  let wanted=new Map(Object.keys(images).map(id=>[id,{priority:100-Number(id),full:true}]))
  const step=()=>{
    const frame=[],versions=[];const more=pool.update(wanted,t=>{frame.push(t);uploaded.push(t);versions.push(t.source.version)},()=>wakes++)
    assert(frame.length<=4)
    assert.deepEqual(frame.map(t=>t.source.version),versions,'UV views must be created before uploading their shared image')
    assert(pool.stats.fullBytes<=cost*2);assert(pool.stats.previewBytes<=small*12)
    assert(pool.stats.pending<=2)
    return more
  }
  for(let frame=0;frame<50;frame++){
    step();const pending=queue.splice(0);pending.forEach(q=>q.finish());await tick()
  }
  assert.equal(peak,2);assert.equal(pool.stats.pending,0);assert(requests.some(u=>u.includes('/native/')))
  assert(requests.filter(u=>u.includes('/native/')).length<=2,'only budget-admitted native images may load')
  assert(a.map&&b.map);assert.notEqual(a.map,b.map);assert.equal(a.map.source,b.map.source)
  assert.equal(b.map.repeat.x,2);assert.equal(b.map.offset.x,.1);assert.equal(a.map.flipY,false)
  assert.equal(step(),false,'settled pool must not request permanent animation frames')
  assert(wakes>0)
  // Native images displaced by another view must actually free their source data.
  const old=a.map,closedBefore=closed
  wanted=new Map([['10',{priority:100,full:true}],['11',{priority:90,full:true}]])
  for(let frame=0;frame<25;frame++){
    now+=11;step();queue.splice(0).forEach(q=>q.finish());await tick()
  }
  assert.equal(a.map,null);assert.equal(old.source.data,null);assert(closed>closedBefore)
  assert(pool.stats.resident<=4)
  wanted=new Map();now+=11;step();assert.equal(pool.stats.resident,0);assert.equal(pool.stats.fullBytes,0);assert.equal(pool.stats.previewBytes,0)
  pool.dispose();pool.dispose();a.dispose();b.dispose()
  console.log('PASS bounded native/overview reservations, concurrent requests, shared UV Sources, idle scheduling and real eviction')

  // Upload queue is frame-limited, even if many completed images arrive together.
  const frames=[],fast=new SourceTextureResidency(images,new AbortController().signal,{maxConcurrent:12,load:async url=>{const t=new THREE.Texture();t.userData.full=url.includes('/native/');return t}})
  wanted=new Map(Object.keys(images).map(id=>[id,{priority:1,full:true}]))
  for(let frame=0;frame<30;frame++){
    const uploads=[];fast.update(wanted,t=>uploads.push(t),()=>{});frames.push(uploads)
    assert(uploads.length<=4);if(uploads.some(t=>t.userData.full))assert.equal(uploads.length,1)
    await tick()
  }
  assert(frames.some(f=>f.length===4));assert(frames.some(f=>f.length===1&&f[0].userData.full));fast.dispose()
  console.log('PASS at most four overview or one native texture upload per rendered frame')

  // Late async completion is safe even when a loader cannot abort its decode.
  let finish,lateClosed=0
  const abort=new AbortController(),late=new SourceTextureResidency(images,abort.signal,{load:()=>new Promise(resolve=>finish=()=>resolve(new THREE.Texture({close:()=>lateClosed++})))})
  const material=new THREE.MeshStandardMaterial();late.register(material,'map','0',[1,1,0,0])
  late.update(new Map([['0',{priority:1,full:true}]]),()=>{},()=>{});assert.equal(late.stats.pending,1)
  abort.abort();finish();await tick()
  assert.equal(late.stats.pending,0);assert.equal(late.textures.length,0);assert.equal(material.map,null);assert.equal(lateClosed,1)
  material.dispose()
  console.log('PASS aborted scene and late decode completion cannot reattach CPU or GPU resources')

  const failures=[],broken=new SourceTextureResidency({...images,'0':{...images['0'],previewUrl:undefined}},new AbortController().signal,{load:async url=>{failures.push(url);throw new Error('404')}})
  const warn=console.warn;console.warn=()=>{}
  try{
    const demand=new Map([['0',{priority:1,full:true}],['1',{priority:1,full:true}]])
    broken.update(demand,()=>{},()=>{});await tick();broken.update(demand,()=>{},()=>{});await tick()
    assert.equal(failures.length,1);assert(failures[0].includes('/previews/'));assert.equal(broken.stats.failed,2)
  }finally{console.warn=warn;broken.dispose()}
  console.log('PASS missing/failed overview requests do not cascade into native-set downloads')

  const {createMapRenderer,releaseMapRenderer,scheduleMapInit}=await import(pathToFileURL(path.join(out,'MapRendererLifecycle.mjs')).href)
  const canvas=new EventTarget()
  assert.throws(()=>createMapRenderer(canvas,()=>{const e=new Event('webglcontextcreationerror');e.statusMessage='GPU resource budget exhausted';canvas.dispatchEvent(e);throw new Error('creation failed')}),/不一定是硬件加速未开启.*GPU resource budget exhausted/)
  for(const lost of [false,true]){
    let disposed=0,forced=0,removed=0
    const renderer={dispose:()=>disposed++,getContext:()=>({isContextLost:()=>lost}),forceContextLoss:()=>forced++,domElement:{remove:()=>removed++}}
    releaseMapRenderer(renderer);releaseMapRenderer(renderer)
    assert.equal(disposed,1);assert.equal(forced,lost?0:1);assert.equal(removed,1)
  }
  const queued=new Map();let calls=0,mapClosed=0,requestId=0
  const schedule=()=>scheduleMapInit(()=>{calls++;return()=>mapClosed++},callback=>{queued.set(++requestId,callback);return requestId},id=>queued.delete(id))
  const trial=schedule();trial();assert.equal(queued.size,0);assert.equal(calls,0)
  const actual=schedule();queued.values().next().value();queued.clear();assert.equal(calls,1);actual();actual();assert.equal(mapClosed,1)
  console.log('PASS StrictMode trial initialization is cancelled before creating any GL context')
  let attempts=0
  assert.throws(()=>createMapRenderer(canvas,()=>{attempts++;const e=new Event('webglcontextcreationerror');e.statusMessage='Web page caused context loss and was blocked';canvas.dispatchEvent(e);throw new Error('creation failed')}),/反复重试不能解除封锁/)
  assert.throws(()=>createMapRenderer(canvas,()=>{attempts++;throw new Error('should not allocate again')}),/封锁/);assert.equal(attempts,1)
  console.log('PASS a browser-blocked page does not repeatedly allocate or claim missing PNGs')
  const view=fs.readFileSync(path.join(root,'src/components/ThreeMapView.tsx'),'utf8')
  assert(!view.includes('location.reload()'));assert(!view.includes("setQuality('source')"))
  assert(view.includes('[props.map,retry,mapId,mapName]'), 'presentation switches must not recreate the WebGL runtime')
  assert(view.includes('activate(props.entryView)') && view.includes('!!projection && !!latest.current.entryView'),
    'render only when the current view is attached to the scene')
  assert(view.includes('new TrenchScene(mapId)'))
  assert(view.includes('abort.abort(); scheduler.dispose()'));assert(view.includes('releaseMapRenderer(renderer)'))
  assert(view.includes('terrain.pendingResources'));assert(view.includes('renderer.initTexture(texture)'))
  console.log('PASS renderer creation diagnostics, idempotent context release and 3D-only retry wiring')
}
main().catch(error=>{console.error(error);process.exitCode=1})
