const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),ts=require('typescript')
const {pathToFileURL}=require('node:url'),root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')
let checks=0
function check(name,fn){fn();checks++;console.log('PASS',name)}
async function main(){
  const {build}=await import('rolldown'),THREE=await import('three'),out=path.join(root,'tmp/tests-safety');fs.mkdirSync(out,{recursive:true})
  for(const name of ['TrenchTerrainChunks','AdaptiveQuality','GraphicsDiagnostics','TrenchOriginalAssets','RenderScheduler'])await build({input:path.join(root,'src/three/'+name+'.ts'),external:['three'],output:{file:path.join(out,name+'.mjs'),format:'esm'},logLevel:'silent'})
  const {TrenchTerrainChunks}=await import(pathToFileURL(path.join(out,'TrenchTerrainChunks.mjs')).href)
  const {AdaptiveQuality}=await import(pathToFileURL(path.join(out,'AdaptiveQuality.mjs')).href)
  const {RenderScheduler}=await import(pathToFileURL(path.join(out,'RenderScheduler.mjs')).href)
  const diagnostics=await import(pathToFileURL(path.join(out,'GraphicsDiagnostics.mjs')).href)
  const top=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'))),stream=JSON.parse(fs.readFileSync(path.join(folder,top.geometry.streamingUrl))),native=JSON.parse(fs.readFileSync(path.join(folder,top.geometry.originalUrl)))
  check('versioned display index matches the complete immutable source manifest',()=>{
    assert.equal(stream.sourceManifestSha256,crypto.createHash('sha256').update(fs.readFileSync(path.join(folder,top.geometry.originalUrl))).digest('hex'))
    assert(top.geometry.streamingUrl.split('/').length===3);assert(stream.stats.lowestModelTrianglesInstanced<2800000)
    assert.equal(stream.terrain.length,100);assert(stream.stats.nativeLods>1300)
    assert(fs.readFileSync(path.join(root,'vite.config.ts'),'utf8').includes('**/public/scene/**'))
  })
  check('every LOD retains verified source sections and valid original/declared material bindings',()=>{
    const materials=new Map([...native.materials,...stream.materials].map(m=>[m.id,m]))
    for(const [id,levels] of Object.entries(stream.models)){
      const mesh=native.meshes.find(m=>m.id===id);assert(mesh)
      assert(!mesh.asset.includes('/Vegetation'))
      for(const level of levels){
        assert(level.source.sectionTableVerified);assert(level.triangles<mesh.indices.count/3)
        let end=0
        for(const part of level.groups){assert.equal(part.start,end);assert(part.slot<level.bindings.length);end+=part.count}
        assert.equal(end,level.indices.count)
        for(const binding of level.bindings)if(typeof binding==='number')assert(mesh.placements.every(p=>binding<p.materials.length));else assert(materials.has(binding))
      }
    }
    const images={...native.textures,...stream.textures},cost=Object.values(images).reduce((n,t)=>n+Math.ceil(t.previewWidth*t.previewHeight*4*4/3),0)
    assert(cost<=64*1024**2,'all overview mips must fit together, not permanently starve some materials')
  })
  const tiles=[{id:'left',x:0,z:0,sizeX:128,sizeZ:128,uv:[0,0,1,1]},{id:'right',x:128,z:0,sizeX:128,sizeZ:128,uv:[0,0,1,1]}]
  const height=(x,z)=>Math.sin(x*.08)*3+Math.cos(z*.17)*2
  const terrain=new TrenchTerrainChunks(tiles,{register(){},setColorEnabled(){}},height,-6,6)
  const camera=new THREE.PerspectiveCamera(70,2,1,3000);camera.position.set(64,50,200);camera.lookAt(128,0,64);camera.updateMatrixWorld()
  terrain.update(camera,750)
  check('one/two/four-metre terrain LOD edges share the same heights without cracks',()=>{
    // Compare every fine edge vertex to its containing coarse edge segment.
    const fine=terrain.geometry(tiles[0],1),coarse=terrain.geometry(tiles[1],4),fp=fine.getAttribute('position'),cp=coarse.getAttribute('position')
    const edge=[];for(let i=0;i<cp.count;i++)if(Math.abs(cp.getX(i)-128)<.001)edge.push([cp.getZ(i),cp.getY(i)])
    edge.sort((a,b)=>a[0]-b[0])
    for(let i=0;i<fp.count;i++)if(Math.abs(fp.getX(i)-128)<.001){
      const z=fp.getZ(i),a=Math.min(edge.length-2,Math.floor(z/4)),u=(z-edge[a][0])/4
      assert(Math.abs(fp.getY(i)-(edge[a][1]*(1-u)+edge[a+1][1]*u))<1e-5)
    }
  })
  check('terrain display sampling follows triangles while retaining the original height function',()=>{
    assert(Number.isFinite(terrain.sampleDisplayHeight(10.5,10.5)))
    const before=height(10.5,10.5);terrain.update(camera,750);assert.equal(height(10.5,10.5),before)
    terrain.setMode('height');assert(terrain.group.children.every(m=>m.material.vertexColors&&m.material.map===null))
    terrain.dispose();assert.equal(terrain.group.children.length,0)
  })
  check('automatic quality counts consecutive long frames but ignores idle gaps; every profile is finite',()=>{
    let changes=0,now=0;const quality=new AdaptiveQuality('auto',()=>changes++)
    assert.equal(quality.profile.pixels,750000)
    for(let i=0;i<2000;i++)quality.observe(now+=16,true)
    assert.equal(quality.profile.pixels,1300000,'automatic upgrades must stop at balanced');const before=quality.profile.pixels
    quality.observe(now+=1000,false);assert.equal(quality.profile.pixels,before)
    quality.observe(now+=5000,true);assert(quality.profile.pixels<before);assert(changes>0)
    quality.setMode('source');assert(Number.isFinite(quality.profile.pixels));assert(quality.profile.source.triangles<=6000000)
  })
  check('explicit clear quality retains a safety downgrade and ignores idle gaps with fast measured work',()=>{
    let changes=0,now=0;const quality=new AdaptiveQuality('sharp',()=>changes++)
    assert.equal(quality.profile.pixels,1600000);assert.equal(quality.profile.source.fullBytes,192*1024**2)
    quality.observe(now=5000,false,2);quality.observe(now=10000,true,2)
    assert.equal(quality.profile.name,'清晰')
    for(let i=0;i<100;i++)quality.observe(now+=40,true,40)
    assert(quality.safetyLimited);assert(quality.profile.pixels<1600000);assert(changes>0)
    const safe=quality.profile.pixels;for(let i=0;i<2000;i++)quality.observe(now+=16,true,5)
    assert.equal(quality.profile.pixels,safe,'manual safety downgrade must not oscillate back up')
  })
  check('reentrant camera changes still allow continuous slow frames to trigger a safety downgrade',()=>{
    let now=0,queued,id=0
    const quality=new AdaptiveQuality('sharp',()=>{})
    const scheduler=new RenderScheduler(continuous=>{scheduler.invalidate();quality.observe(now,continuous,40);return true},()=>true,
      callback=>{queued=callback;return ++id},()=>{queued=undefined})
    scheduler.invalidate()
    for(let i=0;i<125;i++){const step=queued;queued=undefined;now+=40;step(now)}
    assert(quality.safetyLimited);assert.notEqual(quality.profile.name,'清晰')
    scheduler.dispose();assert.equal(queued,undefined)
  })
  check('copied diagnostics redact paths/URLs and contain no tactical payload',()=>{
    const text=diagnostics.diagnosticText({version:1,stage:'failed',profile:'light',triangles:1,drawCalls:1,geometryBytes:1,nativeTextureBytes:1,previewTextureBytes:1,pendingTextures:0,frameMs:1,message:'failed https://example.com/private D:\\private\\secret.png'})
    assert(!text.includes('example.com'));assert(!text.includes('secret.png'));assert(text.includes('[resource-url]'))
  })
  const {TrenchOriginalAssets}=await import(pathToFileURL(path.join(out,'TrenchOriginalAssets.mjs')).href)
  const bytes=[];let cursor=0
  const add=(array,count)=>{const b=Buffer.from(array.buffer,array.byteOffset,array.byteLength),r={byteOffset:cursor,count};bytes.push(b);cursor+=b.length;return r}
  const positions=add(new Float32Array([-1,-1,0,1,-1,0,0,1,0,0,0,0]),4),normals=add(new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1]),4),uvs=add(new Float32Array([0,0,1,0,.5,1,.5,.5]),4)
  const low=add(new Uint32Array([0,1,2]),3),high=add(new Uint32Array([0,1,3,1,2,3,2,0,3]),9)
  const matrices=new Float32Array(32);matrices.set(new THREE.Matrix4().elements);matrices.set(new THREE.Matrix4().makeTranslation(0,0,-100).elements,16)
  const placed=add(matrices,2),payload=Buffer.concat(bytes),buffer=payload.buffer.slice(payload.byteOffset,payload.byteOffset+payload.byteLength),hash=crypto.createHash('sha256').update(payload).digest('hex')
  const geometry={id:'fixture',url:'fixture',positions,normals,uvs},group=new THREE.Group(),runtime=new TrenchOriginalAssets(group,{add(){}})
  await runtime.load({version:1,profile:'source-fidelity',textures:{},materials:[{id:'m',asset:'fixture',baseColor:[.18,.18,.18,1],roughness:1,metalness:0,alphaTest:0,twoSided:false,uvScaleOffset:[1,1,0,0],restoration:'test'},
    {id:'glass',asset:'source-glass',baseColor:[.5,.5,.5,1],roughness:.1,metalness:0,alphaTest:0,twoSided:false,uvScaleOffset:[1,1,0,0],restoration:'source-constant',opacity:.2,transparent:true}],
    meshes:[{...geometry,name:'fixture',asset:'fixture',indices:high,groups:[{start:0,count:9,slot:0}],placements:[{materials:['m'],instances:placed}]}]},async()=>buffer,new AbortController().signal,()=>{},
    {models:{fixture:[{...geometry,indices:low,groups:[{start:0,count:3,slot:0}],bindings:[0],triangles:1}]},materials:[],textures:{},cellSize:128})
  check('source optical opacity survives material/height/structure mode changes',()=>{
    const glass=runtime.materials.find(m=>m.name==='source-glass')
    assert.equal(glass.opacity,.2);assert(glass.transparent&&!glass.depthWrite)
    runtime.setMode('height');assert.equal(glass.opacity,.24)
    runtime.setMode('structure');assert.equal(glass.opacity,.2);assert(glass.transparent&&!glass.depthWrite)
    runtime.setMode('material');assert.equal(glass.opacity,.2);assert(glass.transparent&&!glass.depthWrite)
    const solid=runtime.materials.find(m=>m.name==='fixture');assert.equal(solid.opacity,1);assert(!solid.transparent&&solid.depthWrite)
  })
  check('LOD selection is per instance, has 20% hysteresis and cannot mutate source transforms',()=>{
    const camera=new THREE.PerspectiveCamera(43,1,1,1000),budget={triangles:100,fullBytes:0,previewBytes:0,geometryBytes:1024**2}
    const view=z=>{camera.position.set(0,0,z);camera.lookAt(0,0,-10);camera.updateMatrixWorld();runtime.update(camera,750,()=>{},()=>{},budget);return group.children.filter(o=>o.visible).map(o=>[o.userData.displayLod,o.count])}
    assert.deepEqual(view(5).sort(),[[0,1],[1,1]])
    assert(view(10).some(([level])=>level===1),'small distance changes must not downgrade immediately')
    assert(view(14).every(([level])=>level===0))
    assert(view(10).every(([level])=>level===0),'crossing the nominal threshold alone must not upgrade')
    assert(view(8).some(([level])=>level===1))
    assert.equal(crypto.createHash('sha256').update(Buffer.from(buffer)).digest('hex'),hash)
    runtime.dispose()
  })
  check('real loss persists a safe next startup without editing the tactical store; manual retry works with full storage',()=>{
    const values=new Map([['deltaforce-map-presentation','3d'],['deltaforce-tactical-map-v1','unchanged-tactics']])
    const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}
    const window=new EventTarget(),location={search:'',href:'http://127.0.0.1/'},history={state:null,replaceState(){}}
    const compile=()=>{
      const m={exports:{}},source=ts.transpileModule(fs.readFileSync(path.join(root,'src/hooks/useMapPresentation.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
      const require=s=>s==='react'?{useCallback:fn=>fn,useSyncExternalStore:(_subscribe,snapshot)=>snapshot()}:s.includes('GraphicsDiagnostics')?diagnostics:{supportsThreeView:id=>id==='trench',resolveMapPresentation:(_id,p)=>p}
      new Function('require','module','exports','window','location','history','localStorage',source)(require,m,m.exports,window,location,history,storage)
      return m.exports
    }
    let module=compile();assert.equal(module.useMapPresentation('trench').mode,'3d')
    values.set(diagnostics.THREE_FAILURE_KEY,JSON.stringify({version:1,kind:'context-lost'}))
    module=compile();assert.equal(module.useMapPresentation('trench').mode,'2d')
    module.useMapPresentation('trench').setMode('3d');assert.equal(module.useMapPresentation('trench').mode,'3d')
    storage.setItem=()=>{throw new Error('Quota exceeded')};module.useMapPresentation('trench').setMode('2d');assert.equal(module.useMapPresentation('trench').mode,'2d')
    assert.equal(values.get('deltaforce-tactical-map-v1'),'unchanged-tactics')
  })
  console.log(`\n${checks} source safety regressions passed.`)
}
main().catch(e=>{console.error(e);process.exitCode=1})
