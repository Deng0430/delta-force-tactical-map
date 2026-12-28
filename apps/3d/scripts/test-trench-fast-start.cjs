// Exercise both actual scene load paths without creating a GPU context.
// The renderer-tree draw count is a deterministic structural comparison, not FPS.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')
const manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'))
const fast=JSON.parse(fs.readFileSync(path.join(folder,manifest.geometry.fastStartUrl),'utf8'))
const next=()=>new Promise(resolve=>setTimeout(resolve,1))
const mib=bytes=>+(bytes/1024**2).toFixed(2)

async function main(){
  const {build}=await import('rolldown'), THREE=await import('three'), output=path.join(root,'tmp/tests-fast-start/runtime.mjs')
  fs.mkdirSync(path.dirname(output),{recursive:true})
  await build({input:path.join(root,'src/three/TrenchScene.ts'),external:['three'],output:{file:output,format:'esm'},logLevel:'silent'})
  const releaseRuntime=path.join(path.dirname(output),'release.mjs')
  await build({input:path.join(root,'scripts/trenchReleaseAssets.ts'),platform:'node',output:{file:releaseRuntime,format:'esm'},logLevel:'silent'})
  const {trenchReleaseAssets,copyTrenchReleasePublic}=await import(pathToFileURL(releaseRuntime).href)
  const published=trenchReleaseAssets(folder)
  for(const chunk of [...fast.startup,...fast.overview]){
    assert.match(chunk.url,/\/(?:base|overview)-[a-f0-9]{24}\.json$/)
    assert(!published.has(chunk.url),chunk.url)
  }
  const catalog=JSON.parse(fs.readFileSync(path.join(folder,'compact/manifest.json')))
  assert(published.has('compact/manifest.json') && published.has('interactors/zipline-buffers-v1.json'))
  for(const name of [catalog.terrain.url,catalog.terrain.textureUrl,catalog.geometry.colorAtlas.colorUrl,catalog.geometry.url,...catalog.geometry.additionalUrls]) assert(published.has('compact/'+name))
  const crawl=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?crawl(path.join(dir,entry.name)):[path.join(dir,entry.name)])
  const complete=crawl(folder).reduce((n,file)=>n+fs.statSync(file).size,0)
  const release=[...published].reduce((n,name)=>n+fs.statSync(path.join(folder,name)).size,0)
  assert(complete-release>800*1024**2)
  console.log('PASS release allowlist covers every active and fallback file; excluding archived output:',JSON.stringify({
    completeMiB:mib(complete),releaseMiB:mib(release),archiveMiB:mib(complete-release),
  }))
  const fixture=fs.mkdtempSync(path.join(path.dirname(output),'release-fixture-')), pub=path.join(fixture,'public'), dest=path.join(fixture,'dist')
  for(const [name,content] of Object.entries({
    'scene/trench/compact/manifest.json':'{"terrain":{"url":"height.json","textureUrl":"ground.webp"},"geometry":{"url":"models.json","additionalUrls":["models-1.json"],"colorAtlas":{"colorUrl":"color.webp"}}}',
    'scene/trench/compact/height.json':'height',
    'scene/trench/compact/ground.webp':'surface',
    'scene/trench/compact/color.webp':'atlas',
    'scene/trench/compact/models.json':'live',
    'scene/trench/compact/models-1.json':'part 2',
    'scene/trench/interactors/zipline-buffers-v1.json':'rope',
    'scene/trench/retired/unused.bin':'archive',
    'maps/trench/0/0/0.webp':'2D icon',
  })){
    const file=path.join(pub,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,content)
  }
  const subset=trenchReleaseAssets(path.join(pub,'scene/trench'))
  assert(subset.has('compact/models-1.json'))
  assert(!subset.has('retired/unused.bin'))
  // Public checkout without private scenes must still build the 2D app.
  await copyTrenchReleasePublic(pub,dest,pub,false)
  assert(fs.existsSync(path.join(dest,'maps/trench/0/0/0.webp')))
  assert(!fs.existsSync(path.join(dest,'scene')))
  assert(!fs.existsSync(path.join(dest,'scene/trench/retired')))
  assert(fs.existsSync(path.join(pub,'scene/trench/retired/unused.bin')))
  await assert.rejects(copyTrenchReleasePublic(pub,path.join(pub,'dist')),/不能.*重叠/)
  console.log('PASS production copy preserves 2D data and source archives while excluding retired scene packs from output')
  const {TrenchScene}=await import(pathToFileURL(output).href), oldFetch=globalThis.fetch,oldTexture=THREE.TextureLoader.prototype.loadAsync
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture()
  const measure=async optimized=>{
    const requests=[],scene=new TrenchScene('trench','archive'),controller=new AbortController()
    globalThis.fetch=async(url,{signal}={})=>{
      const relative=String(url).replace(/^\/scene\/trench\//,'')
      if(optimized)assert.doesNotMatch(relative,/\.(?:bin|gz)$/i,'background scene buffers must not trigger download managers')
      const file=path.resolve(folder,relative)
      assert(file.startsWith(folder+path.sep))
      requests.push({relative,bytes:fs.statSync(file).size})
      if(!optimized&&relative==='manifest.json'){
        const top=structuredClone(manifest)
        delete top.geometry.fastStartUrl
        return Response.json(top)
      }
      return new Response(await fs.promises.readFile(file,{signal}),{headers:{'Content-Type':relative.endsWith('.bin')?'application/octet-stream':'application/json'}})
    }
    const options={enabled:false,smallTextures:false,budget:{instances:48,triangles:120000,distance:85},
      sourceBudget:{triangles:3000000,fullBytes:128*1024**2,previewBytes:64*1024**2,geometryBytes:128*1024**2},
      viewportHeight:1000,uploadTexture(){}}
    const camera=new THREE.PerspectiveCamera(43,1.7,1,8000),frustum=new THREE.Frustum(),projection=new THREE.Matrix4()
    const look=(x,y,z,tx,ty,tz)=>{camera.position.set(x,y,z);camera.lookAt(tx,ty,tz);camera.updateMatrixWorld()}
    const inspect=()=>{
      scene.root.updateMatrixWorld(true)
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
      let calls=0,triangles=0
      scene.root.traverseVisible(mesh=>{
        if(!mesh.isMesh || mesh.frustumCulled&&!frustum.intersectsObject(mesh))return
        const instances=mesh.isInstancedMesh?mesh.count:1
        if(!instances)return
        if(Array.isArray(mesh.material))calls+=mesh.geometry.groups.length
        else calls++
        triangles+=instances*mesh.geometry.index.count/3
      })
      return {calls,triangles}
    }
    const update=()=>scene.update(camera,false,()=>{},options)
    const until=async predicate=>{
      for(let i=0;i<420;i++){update();if(predicate())return;await next()}
      throw new Error('scene did not reach expected steady state '+JSON.stringify(scene.sourceDisplayStats))
    }
    try {
      await scene.load(()=>{},controller.signal)
      const startup={requests:requests.length,bytes:requests.reduce((n,r)=>n+r.bytes,0)}
      assert.equal(scene.renderStats.instances,16805)
      assert.equal(scene.collision.stats.instances,16805)
      assert.equal(scene.renderStats.triangles,45727001)
      if(optimized){
        assert.equal(requests.filter(req=>req.relative.includes('/base-')).length,fast.startup.length)
        assert(!requests.some(req=>/\/buffers\/[^/]+\.json$/.test(req.relative)),'startup cannot read archived detail geometry')
      }
      look(720,1050,1050,0,0,0)
      const target=optimized?fast.overview.reduce((n,c)=>n+c.parts.length,0):0
      await until(()=>!scene.pendingResources&&scene.sourceDisplayStats.overviewCalls===target&&scene.sourceVisibleInstances===16805)
      const overview=inspect()
      if(optimized){
        const merged=scene.root.getObjectByName('trench-overview-static')
        assert(merged.children.every(item=>item.visible))
        assert.equal(new Set(fast.overview.flatMap(item=>item.keys)).size,602)
        look(-220,80,180,-200,0,150)
        await until(()=>scene.sourceDisplayStats.detailCacheBytes>0&&!scene.sourceDisplayStats.overviewCalls)
        assert(merged.children.every(item=>!item.visible),'near the ground use the original instances')
        assert(scene.sourceDisplayStats.detailCacheBytes<=80*1024**2)
        assert(scene.sourceDisplayStats.geometryBytes+scene.terrainDisplayStats.geometryBytes<=options.sourceBudget.geometryBytes)
        assert(scene.sourceVisibleInstances>0)
      }
      return {startup,overview}
    }finally{controller.abort();scene.dispose()}
  }
  try{
    const current=await measure(true), old=await measure(false)
    assert(current.startup.bytes<old.startup.bytes*.7,'reduce bytes needed before the first frame by at least 30%')
    assert(current.overview.calls<old.overview.calls*.7,'reduce overview draw submissions by at least 30%')
    assert(current.overview.calls<1000)
    assert(Math.abs(current.overview.triangles-old.overview.triangles)<100000,'do not gain overview speed by dropping scenery')
    console.log('PASS early bytes and overview draw groups (no GPU):',JSON.stringify({
      startMiB:[mib(old.startup.bytes),mib(current.startup.bytes)],requests:[old.startup.requests,current.startup.requests],
      calls:[old.overview.calls,current.overview.calls],renderedTriangles:[old.overview.triangles,current.overview.triangles],
    }))
    console.log('PASS all source placements and exact collision are ready before detail or overview requests; near detail streams within its memory budget')
  } finally { globalThis.fetch=oldFetch;THREE.TextureLoader.prototype.loadAsync=oldTexture }
}
main().catch(error=>{console.error(error);process.exitCode=1})
