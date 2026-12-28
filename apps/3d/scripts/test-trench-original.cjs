/* Source fidelity assertions: actual payloads, not a claim of pixel parity. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')
const read=name=>JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'))
const top=read('manifest.json'),full=read(top.geometry.originalUrl),nativeFolder=path.posix.dirname(top.geometry.originalUrl)
const unpack=name=>{const e=read(name),b=zlib.gunzipSync(Buffer.from(e.data,'base64'));assert.equal(b.length,e.rawBytes);assert.equal(crypto.createHash('sha256').update(b).digest('hex'),e.sha256);return b}
async function main(){
  assert.match(top.geometry.originalUrl,/^original\/restored-[a-f0-9]+\/manifest\.json$/)
  assert.equal(full.profile,'source-fidelity');assert.equal(full.geometryLodDowngrade,false);assert.equal(full.proceduralSurfaceTextures,false)
  const evidence=read(nativeFolder+'/source-evidence.json'),byId=new Map(evidence.map(e=>[e.id,e])),materialIds=new Set(full.materials.map(m=>m.id))
  let instances=0,triangles=0,unique=0
  const chunks=new Map()
  for(const mesh of full.meshes){const records=chunks.get(mesh.url)||[];records.push(mesh);chunks.set(mesh.url,records)}
  for(const [url,meshes] of chunks){
    const b=unpack(url)
    for(const m of meshes){
      assert(byId.get(m.id).nativeHighestRecoveredGeometry)
      assert.equal(m.positions.count,m.normals.count);assert.equal(m.positions.count,m.uvs.count)
      for(const [range,size] of [[m.positions,3],[m.normals,3],[m.uvs,2]]){
        assert(range.byteOffset+range.count*size*4<=b.length)
        for(let i=0;i<range.count*size;i++)assert(Number.isFinite(b.readFloatLE(range.byteOffset+i*4)))
      }
      assert(m.indices.byteOffset+m.indices.count*4<=b.length)
      for(let i=0;i<m.indices.count;i++)assert(b.readUInt32LE(m.indices.byteOffset+i*4)<m.positions.count)
      let end=0
      for(const group of m.groups){assert.equal(group.start,end);assert(group.count>0&&group.count%3===0);end+=group.count}
      assert.equal(end,m.indices.count)
      let count=0
      for(const p of m.placements){
        assert(p.materials.every(id=>materialIds.has(id)));assert(m.groups.every(g=>g.slot<p.materials.length))
        assert(p.instances.byteOffset+p.instances.count*64<=b.length)
        for(let i=0;i<p.instances.count*16;i++)assert(Number.isFinite(b.readFloatLE(p.instances.byteOffset+i*4)))
        count+=p.instances.count
      }
      instances+=count;triangles+=count*m.indices.count/3;unique+=m.indices.count/3
    }
  }
  assert.equal(instances,full.stats.instances);assert.equal(triangles,full.stats.trianglesInstanced);assert.equal(unique,full.stats.trianglesUnique)
  const trees=full.meshes.filter(m=>m.name.includes('SpruceDead'))
  assert.equal(trees.length,2);assert(trees.every(m=>m.indices.count/3>4000));assert.equal(trees.reduce((n,m)=>n+m.placements.reduce((s,p)=>s+p.instances.count,0),0),7)
  const rocks=full.meshes.filter(m=>/\/Biome\/.*\/Rocks\//.test(m.asset)&&!/Ground_Overlays/.test(m.asset))
  assert.equal(rocks.length,8);assert(rocks.every(m=>m.indices.count/3>4000))
  console.log(`PASS ${full.meshes.length} highest recovered meshes, ${instances} placements, original face sections and native UVs; seven crossed impostors replaced`)
  const textureSetHash=crypto.createHash('sha256'),priorTextureSetHash=crypto.createHash('sha256');let textureIndex=0
  for(const t of Object.values(full.textures)){
    const b=fs.readFileSync(path.join(folder,t.url));assert.equal(b.length,t.bytes);assert.equal(crypto.createHash('sha256').update(b).digest('hex'),t.sha256)
    textureSetHash.update(b);if(textureIndex++<791)priorTextureSetHash.update(b)
    assert.equal(b.toString('ascii',12,16),'IHDR');assert.equal(b.readUInt32BE(16),t.width);assert.equal(b.readUInt32BE(20),t.height)
    const mip=fs.readFileSync(path.join(folder,t.previewUrl))
    assert.equal(crypto.createHash('sha256').update(mip).digest('hex'),t.previewSha256);assert.equal(mip.length,t.previewBytes)
    assert.equal(mip.readUInt32BE(16),t.previewWidth);assert.equal(mip.readUInt32BE(20),t.previewHeight)
    assert(Math.max(t.previewWidth,t.previewHeight)<=128)
  }
  assert.equal(full.streaming.nativeTexturesUnmodified,true)
  assert.equal(full.streaming.nativeTextureSetSha256,textureSetHash.digest('hex'))
  assert.equal(priorTextureSetHash.digest('hex'),'bbf6dc6f58b18d25fb014e53c8ff00bb3d1cec7687e6e60e7f7fd5499cb10998','pre-existing native images must not be changed by streaming/restoration')
  assert.equal(full.terrain.step,1);assert.equal(unpack(full.terrain.url).length,1201*1201*4)
  console.log('PASS independent source PNG dimensions/hashes, no atlas substitution and unquantized one-metre terrain')
  const {build}=await import('rolldown'),THREE=await import('three')
  const output=path.join(root,'tmp/tests-original/runtime.mjs');fs.mkdirSync(path.dirname(output),{recursive:true})
  await build({input:path.join(root,'src/three/TrenchOriginalAssets.ts'),external:['three'],output:{file:output,format:'esm'},logLevel:'silent'})
  const {TrenchOriginalAssets}=await import(pathToFileURL(output).href)
  const selected=[trees[0],rocks[0]],ids=new Set(selected.flatMap(m=>m.placements.flatMap(p=>p.materials)))
  const subset={...full,meshes:selected,materials:full.materials.filter(m=>ids.has(m.id))}
  const group=new THREE.Group(),contacts=[],collision={add:(...args)=>contacts.push(args)},runtime=new TrenchOriginalAssets(group,collision)
  const old=THREE.TextureLoader.prototype.loadAsync
  const inspectionBudget={triangles:10000000,fullBytes:128*1024**2,previewBytes:72*1024**2,geometryBytes:128*1024**2}
  const requests=[]
  THREE.TextureLoader.prototype.loadAsync=async url=>{requests.push(url);return new THREE.Texture()}
  try{
    await runtime.load(subset,async name=>{const b=unpack(name);return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)},new AbortController().signal,()=>{})
    assert.equal(runtime.stats.instances,selected.reduce((s,m)=>s+m.placements.reduce((n,p)=>n+p.instances.count,0),0))
    assert(contacts.length>0);assert.equal(requests.length,0,'CPU geometry load must not fetch the native texture set')
    assert(group.children.every(o=>!o.visible))
    const camera=new THREE.PerspectiveCamera(55,1.5,1,8000);camera.position.set(0,1500,1600);camera.lookAt(0,0,0);camera.updateMatrixWorld()
    const uploadCounts=[]
    for(let frame=0;frame<80;frame++){
      let uploads=0;runtime.update(camera,1080,()=>uploads++,()=>{},inspectionBudget);uploadCounts.push(uploads)
      await new Promise(resolve=>setImmediate(resolve))
    }
    assert(requests.length>0);assert(uploadCounts.every(n=>n<=4));assert(runtime.textures.every(t=>t.flipY===false))
    assert(runtime.materials.some(m=>m.map));assert(runtime.materials.every(m=>m.onBeforeCompile===THREE.Material.prototype.onBeforeCompile))
    assert(runtime.textureStats.fullBytes<=256*1024**2);assert(runtime.textureStats.previewBytes<=96*1024**2)
    const frozen=group.children.map(o=>o.instanceMatrix.version)
    assert.equal(runtime.update(camera,1080,()=>{},()=>{},inspectionBudget),false)
    assert.deepEqual(group.children.map(o=>o.instanceMatrix.version),frozen,'idle texture wakes must not reupload instance matrices')
    camera.lookAt(0,5000,1600);camera.updateMatrixWorld();runtime.update(camera,1080,()=>{},()=>{},inspectionBudget)
    assert.equal(runtime.stats.visibleInstances,0);assert(group.children.every(o=>!o.visible))
    runtime.setMode('structure');assert(runtime.materials.every(m=>m.wireframe));runtime.setMode('material');assert(runtime.materials.every(m=>!m.wireframe))
    const objects=[...group.children];runtime.dispose();assert.equal(group.children.length,0);assert.equal(runtime.textures.length,0)
    assert(objects.every(o=>o.name.startsWith('original:')))
  }finally{THREE.TextureLoader.prototype.loadAsync=old;runtime.dispose()}
  console.log('PASS source runtime demand loading, visibility, idle matrices, collision registration and disposal')
  const sceneOutput=path.join(root,'tmp/tests-original/scene.mjs')
  await build({input:path.join(root,'src/three/TrenchScene.ts'),external:['three'],output:{file:sceneOutput,format:'esm'},logLevel:'silent'})
  const {TrenchScene}=await import(pathToFileURL(sceneOutput).href),scene=new TrenchScene('trench','archive')
  const previousFetch=globalThis.fetch
  const field=Float32Array.from([0,1,2,1,2,3,2,3,4]),envelope={encoding:'gzip-base64',data:zlib.gzipSync(Buffer.from(field.buffer)).toString('base64')}
  globalThis.fetch=async url=>{
    const name=String(url).replace('/scene/trench/','')
    if(name==='manifest.json')return new Response(JSON.stringify({...top,geometry:{...top.geometry,streamingUrl:undefined}}))
    if(name===top.geometry.originalUrl)return new Response(JSON.stringify({...subset,terrain:{...full.terrain,width:3,height:3,minX:-1,minZ:-1,url:'test-field.json'}}))
    if(name==='test-field.json')return new Response(JSON.stringify(envelope))
    return new Response(fs.readFileSync(path.join(folder,name)))
  }
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture()
  try{
    scene.setMode('height')
    await scene.load(()=>{},new AbortController().signal)
    assert.equal(scene.heights.length,9);assert.equal(scene.manifest.terrain.step,1)
    assert.equal(scene.terrainMesh.geometry.getAttribute('position').count,9)
    assert.equal(scene.sampleDisplayHeight(0,0),2);assert(scene.terrainMesh.material.vertexColors)
    const overview=new THREE.PerspectiveCamera(55,1.5,1,8000);overview.position.set(0,1500,1600);overview.lookAt(0,0,0);overview.updateMatrixWorld()
    scene.update(overview,false,()=>{}, {enabled:true,smallTextures:true,budget:{instances:0,triangles:0,distance:0},sourceBudget:inspectionBudget})
    const originals=scene.root.children.filter(o=>o.name.startsWith('original:'))
    assert(originals.length);const geometries=originals.map(o=>o.geometry)
    scene.update(new THREE.PerspectiveCamera(),false,()=>{}, {enabled:true,smallTextures:true,budget:{instances:0,triangles:0,distance:0}})
    assert(originals.every((o,i)=>o.geometry===geometries[i]))
    scene.setMode('material');assert(scene.terrainMesh.material.map)
  }finally{scene.dispose();globalThis.fetch=previousFetch;THREE.TextureLoader.prototype.loadAsync=old}
  console.log('PASS archived scene uses native terrain/materials and ignores legacy geometry/texture downgrade settings')
}
main().catch(error=>{console.error(error);process.exitCode=1})
