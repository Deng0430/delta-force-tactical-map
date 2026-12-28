const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')
const app = path.resolve(__dirname, '..'), sceneRoot = path.join(app, 'public/scene/trench')
const tick = () => new Promise(resolve => setImmediate(resolve))

async function main() {
  const { build } = await import('rolldown'), THREE = await import('three')
  const out = path.join(app, 'tmp/tests-trench-continuity'); fs.mkdirSync(out, { recursive: true })
  for (const name of ['TrenchColorBootstrap','TrenchOriginalAssets','SourceTextureResidency']) await build({
    input: path.join(app,'src/three',name+'.ts'), external:['three'], output:{file:path.join(out,name+'.mjs'),format:'esm'},logLevel:'silent',
  })
  const { TrenchColorBootstrap, loadTrenchColorBootstrap } = await import(pathToFileURL(path.join(out,'TrenchColorBootstrap.mjs')).href)
  const { TrenchOriginalAssets } = await import(pathToFileURL(path.join(out,'TrenchOriginalAssets.mjs')).href)
  const { SourceTextureResidency } = await import(pathToFileURL(path.join(out,'SourceTextureResidency.mjs')).href)
  const images=Object.fromEntries(['low','high','normal'].map(id=>[id,{url:`${id}-detail.png`,width:256,height:256,role:id==='normal'?'normal':'albedo',previewUrl:`${id}-preview.png`,previewWidth:32,previewHeight:32}]))
  const tileData=new Uint8Array(68*34*4).fill(255)
  for(let y=0;y<34;y++)for(let x=0;x<68;x++){
    const index=(y*68+x)*4;tileData[index+x%2]=0
    if(x<17)tileData[index+3]=0
  }
  const bootstrap=()=>new TrenchColorBootstrap({pages:[{width:68,height:34}],tiles:{low:{page:0,x:1,y:1,size:32,repeat:true},high:{page:0,x:35,y:1,size:32,repeat:true}}},tileData.buffer)
  const control=new AbortController(), material=new THREE.MeshStandardMaterial({alphaTest:.333}), jobs=[]
  const pool=new SourceTextureResidency(images,control.signal,{bootstrap:bootstrap(), load:url=>new Promise(resolve=>jobs.push({url,resolve}))})
  pool.register(material,'map','low',[-2,3,.1,.2]);pool.register(material,'normalMap','normal',[1,1,0,0])
  const base=material.map, shader={uniforms:{},fragmentShader:'#include <map_fragment>'}
  assert(base?.isDataTexture);material.onBeforeCompile(shader)
  assert.match(shader.fragmentShader,/fract\(vMapUv\)/);assert.equal(material.alphaTest,.333)
  assert(shader.uniforms.trenchColorRegion.value.z>0);assert.equal(base.repeat.x,-2)
  assert.equal(pool.stats.previewBytes,tileData.byteLength)
  const wanted=new Map([['low',{pixels:370,priority:700,full:true}],['normal',{pixels:370,priority:370,full:true,colorId:'low'}]])
  pool.update(wanted,()=>{},()=>{})
  assert.equal(jobs.length,1);assert.match(jobs[0].url,/low-detail\.png$/);assert.equal(material.map,base)
  jobs.shift().resolve(new THREE.Texture());await tick();pool.update(wanted,()=>{},()=>{})
  assert.notEqual(material.map,base);assert.equal(shader.uniforms.trenchColorRegion.value.z,0)
  assert.match(jobs[0].url,/normal-detail\.png$/)
  pool.setBudgets(0,64*1024**2)
  assert.equal(material.map,base);assert(shader.uniforms.trenchColorRegion.value.z>0)
  pool.setColorEnabled(material,false);assert.equal(material.map,null)
  pool.setColorEnabled(material,true);assert.equal(material.map,base)
  control.abort();jobs.shift().resolve(new THREE.Texture());await tick()
  assert.equal(material.map,null);assert.equal(pool.stats.previewBytes,0);material.dispose()
  console.log('PASS immediate shared source albedo with alpha, albedo-before-normal, smooth refinement, and downgrade to the same source color')

  const parts=[];let at=0
  const append=(values,count)=>{const data=Buffer.from(values.buffer),range={byteOffset:at,count};parts.push(data);at+=data.length;return range}
  const geometry={id:'fixture',url:'fixture',positions:append(new Float32Array([-1,-1,0,1,-1,0,0,1,0,0,0,0]),4),
    normals:append(new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1]),4),uvs:append(new Float32Array([0,0,1,0,.5,1,.5,.5]),4)}
  const low=append(new Uint32Array([0,1,2]),3),high=append(new Uint32Array([0,1,3,1,2,3,2,0,3]),9)
  const instances=append(new Float32Array(new THREE.Matrix4().elements),1),bytes=Buffer.concat(parts)
  const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),materialSpec=id=>({id,asset:id,baseColor:[1,1,1,1],roughness:1,metalness:0,alphaTest:.333,twoSided:false,map:id,uvScaleOffset:[1,1,0,0],restoration:'source-texture'})
  const record=id=>({...geometry,id,asset:id,name:id,indices:high,groups:[{start:0,count:9,slot:0}],placements:[{materials:['high'],instances}]})
  const lowLevel={...geometry,id:'lowlevel',indices:low,groups:[{start:0,count:3,slot:0}],bindings:['low'],triangles:1}
  const camera=new THREE.PerspectiveCamera(43,1,1,1000),budget={triangles:1000,fullBytes:8*1024**2,previewBytes:8*1024**2,geometryBytes:1024**2}
  const atZ=z=>{camera.position.set(0,0,z);camera.lookAt(0,0,0)}
  const fetchDetail=THREE.TextureLoader.prototype.loadAsync, requests=new Map()
  THREE.TextureLoader.prototype.loadAsync=url=>new Promise(resolve=>requests.set(url,resolve))
  const group=new THREE.Group(),controller=new AbortController(),runtime=new TrenchOriginalAssets(group,{add(){}})
  const run=()=>runtime.update(camera,750,()=>{},()=>{},budget)
  const visible=()=>group.children.filter(o=>o.visible)
  try{
    await runtime.load({version:1,profile:'source-fidelity',meshes:[record('fixture')],materials:[materialSpec('low'),materialSpec('high')],textures:images},async()=>buffer,controller.signal,()=>{},
      {models:{fixture:[lowLevel]},materials:[],textures:{},cellSize:128},bootstrap())
    atZ(15);run();const previous=visible()[0];assert.equal(previous.userData.displayLod,0);assert(previous.material[0].map?.isDataTexture)
    requests.get('/scene/trench/low-detail.png')?.(new THREE.Texture());requests.delete('/scene/trench/low-detail.png');await tick()
    atZ(14.9);run();assert.equal(runtime.stats.matricesWritten,0,'moving camera cannot rewrite unchanged instance matrices')
    atZ(5);run();assert.deepEqual(visible(),[previous]);assert.equal(runtime.stats.pendingLods,1)
    assert(requests.has('/scene/trench/high-detail.png'),'prepare the target material while the previous model stays visible')
    requests.get('/scene/trench/high-detail.png')(new THREE.Texture());requests.delete('/scene/trench/high-detail.png');await tick();run()
    assert.equal(visible().length,1);assert.equal(visible()[0].userData.displayLod,1);assert(visible()[0].material[0].map);assert.equal(runtime.stats.pendingLods,0)
  }finally{controller.abort();runtime.dispose();THREE.TextureLoader.prototype.loadAsync=fetchDetail}
  console.log('PASS a close LOD waits for its new color without losing the current mesh or reuploading unchanged matrices')

  const many=new THREE.Group(), manyScenes=new TrenchOriginalAssets(many,{add(){}}), manyAbort=new AbortController()
  try{
    const meshes=Array.from({length:15},(_,i)=>({...record('mesh'+i),placements:[{materials:['plain'],instances}]}))
    const plain={...materialSpec('plain'),map:undefined}
    await manyScenes.load({version:1,profile:'source-fidelity',meshes,materials:[plain],textures:{}},async()=>buffer,manyAbort.signal,()=>{},
      {models:Object.fromEntries(meshes.map(m=>[m.id,[{...lowLevel,bindings:[0]}]])),materials:[],textures:{},cellSize:128})
    atZ(15);manyScenes.update(camera,750,()=>{},()=>{},budget);manyScenes.update(camera,750,()=>{},()=>{},budget)
    assert.equal(manyScenes.stats.visibleInstances,15)
    atZ(5);manyScenes.update(camera,750,()=>{},()=>{},budget)
    assert.equal(manyScenes.stats.pendingLods,3);assert.equal(manyScenes.stats.visibleInstances,15)
    assert.equal(many.children.filter(o=>o.visible).reduce((n,o)=>n+o.count,0),15)
    manyScenes.update(camera,750,()=>{},()=>{},budget);assert.equal(manyScenes.stats.pendingLods,0);assert.equal(manyScenes.stats.visibleInstances,15)
  }finally{manyAbort.abort();manyScenes.dispose()}
  console.log('PASS geometry upload quota retains the previous LOD for every delayed instance without double-drawing')

  const overlay=process.env.TRENCH_SCENE_OVERLAY
  const file=url=>overlay&&fs.existsSync(path.join(overlay,url))?path.join(overlay,url):path.join(sceneRoot,url)
  const read=url=>JSON.parse(fs.readFileSync(file(url),'utf8'))
  const sha=url=>crypto.createHash('sha256').update(fs.readFileSync(file(url))).digest('hex')
  const top=read('manifest.json'), url=top.geometry.textureBootstrapUrl
  assert(url,'active or staged scene must bind its permanent color pack')
  const native=read(top.geometry.originalUrl), display=read(top.geometry.streamingUrl), catalog=read(url), sceneImages={...native.textures,...display.textures}
  const realFetch=globalThis.fetch
  try{
    globalThis.fetch=async uri=>Response.json(read(uri.replace(/^\/scene\/trench\//,'')))
    const packed=async name=>{const file=zlib.gunzipSync(Buffer.from(read(name).data,'base64'));return file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength)}
    const live=await loadTrenchColorBootstrap(url,sceneImages,sha(top.geometry.originalUrl),sha(top.geometry.streamingUrl),packed,new AbortController().signal)
    assert.equal(live.count,910);assert(live.bytes<=7*1024**2)
    const alphaMaterials=[...native.materials,...display.materials].filter(m=>m.alphaTest>0&&m.map)
    assert(alphaMaterials.every(m=>catalog.tiles[m.map]?.size===64));live.dispose()
    await assert.rejects(loadTrenchColorBootstrap(url,sceneImages,'wrong',sha(top.geometry.streamingUrl),packed,new AbortController().signal),/版本不一致/)
  }finally{globalThis.fetch=realFetch}
  console.log('PASS actual 910 albedo tiles and 64px cutouts validate against scene hashes and the fixed preview budget')
}
main().catch(error=>{console.error(error);process.exitCode=1})
