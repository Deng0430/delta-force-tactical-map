const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')
const read=n=>JSON.parse(fs.readFileSync(path.join(folder,n),'utf8'))
const unpack=n=>{const e=read(n),b=zlib.gunzipSync(Buffer.from(e.data,'base64'));assert.equal(crypto.createHash('sha256').update(b).digest('hex'),e.sha256);return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)}
async function main(){
  const {build}=await import('rolldown'),THREE=await import('three'),out=path.join(root,'tmp/tests-lod/runtime.mjs')
  fs.mkdirSync(path.dirname(out),{recursive:true})
  await build({input:path.join(root,'src/three/TrenchOriginalAssets.ts'),external:['three'],output:{file:out,format:'esm'},logLevel:'silent'})
  const {TrenchOriginalAssets}=await import(pathToFileURL(out).href),top=read('manifest.json'),s=read(top.geometry.originalUrl),stream=read(top.geometry.streamingUrl)
  const group=new THREE.Group(),runtime=new TrenchOriginalAssets(group,{add(){}})
  const load=THREE.TextureLoader.prototype.loadAsync;THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture()
  try{
    await runtime.load(s,async n=>unpack(n),new AbortController().signal,()=>{},stream)
    const camera=new THREE.PerspectiveCamera(43,1.7,1,8000)
    for(const [x,y,z,tx,ty,tz] of [[720,1050,1050,0,0,0],[0,1600,0,0,0,0],[-220,80,180,-200,0,150],[100,65,-250,110,0,-260],[300,20,300,320,10,320]]){
      camera.position.set(x,y,z);camera.lookAt(tx,ty,tz);camera.updateMatrixWorld()
      const budget={triangles:3000000,fullBytes:128*1024**2,previewBytes:72*1024**2,geometryBytes:128*1024**2}
      runtime.update(camera,750,()=>{},()=>{},budget,new Map(),180000,8*1024**2)
      console.log('VIEW_BUDGET',JSON.stringify({camera:camera.position.toArray(),...runtime.stats}))
      assert(runtime.stats.visibleTriangles+180000<=budget.triangles)
      assert(runtime.stats.geometryBytes+8*1024**2<=budget.geometryBytes)
      for(let frame=0;frame<600;frame++)if(!runtime.update(camera,750,()=>{},()=>{},budget,new Map(),180000,8*1024**2))break
      assert(group.children.filter(o=>o.visible).length>0)
      if(y>=1000)assert.equal(runtime.stats.visibleInstances,16805,'overview must not drop restored objects to fit the budget')
    }
    assert.equal(runtime.stats.instances,16805)
    assert.throws(()=>runtime.update(camera,750,()=>{},()=>{},{triangles:1,fullBytes:0,previewBytes:0,geometryBytes:128*1024**2}),/安全预算/)
  }finally{runtime.dispose();THREE.TextureLoader.prototype.loadAsync=load}
  console.log('PASS real full-source scene LOD selection, original instance count and bounded display geometry')
}
main().catch(e=>{console.error(e);process.exitCode=1})
