const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {pathToFileURL}=require('node:url'),root=path.resolve(__dirname,'..'),tick=()=>new Promise(r=>setImmediate(r))
const cost=size=>Math.ceil(size*size*4*4/3)
async function main(){
  const {build}=await import('rolldown'),THREE=await import('three'),out=path.join(root,'tmp/tests-texture-tiers')
  fs.mkdirSync(out,{recursive:true})
  for(const name of ['SourceTextureResidency','TextureDisplayLods'])await build({input:path.join(root,'src/three/'+name+'.ts'),external:['three'],output:{file:path.join(out,name+'.mjs'),format:'esm'},logLevel:'silent'})
  const {SourceTextureResidency}=await import(pathToFileURL(path.join(out,'SourceTextureResidency.mjs')).href)
  const {applyTextureDisplayLods}=await import(pathToFileURL(path.join(out,'TextureDisplayLods.mjs')).href)
  const images=Object.fromEntries(['colour','normal'].map(id=>[id,{url:id+'-original-4096.png',width:4096,height:4096,role:id==='normal'?'normal':'albedo',
    previewUrl:id+'-preview.png',previewWidth:96,previewHeight:96,levels:[256,512,1024,...(id==='colour'?[2048]:[])].map(size=>({url:id+'-'+size+'.png',width:size,height:size}))}]))
  let now=0;const requested=[],uploads=[]
  const pool=new SourceTextureResidency(images,new AbortController().signal,{now:()=>now,fullBudgetBytes:128*1024**2,load:async url=>{requested.push(url);const t=new THREE.Texture();t.userData.url=url;return t}})
  const material=new THREE.MeshStandardMaterial(),normal=new THREE.MeshStandardMaterial()
  pool.register(material,'map','colour',[1,1,0,0]);pool.register(normal,'normalMap','normal',[1,1,0,0])
  const wanted=new Map([['colour',{priority:2,full:true,pixels:700}],['normal',{priority:1,full:true,pixels:700}]])
  for(let i=0;i<20;i++){pool.update(wanted,t=>uploads.push(t.userData.url),()=>{});assert(pool.stats.frameUploadBytes<=8*1024**2);await tick()}
  assert(requested.some(url=>url.endsWith('colour-1024.png')));assert(requested.some(url=>url.endsWith('normal-512.png')))
  assert(!requested.some(url=>url.includes('4096')));assert(pool.stats.fullBytes<=128*1024**2)
  const version=material.version
  pool.update(wanted,()=>{},()=>{});assert.equal(material.version,version)
  pool.dispose();assert.equal(pool.stats.fullBytes,0);assert.equal(pool.stats.previewBytes,0)
  console.log('PASS source-derived tiers match projected footprint, cap normals separately, share material programs and never request 4K originals')

  const requests=[],deferred=new SourceTextureResidency({colour:images.colour},new AbortController().signal,{now:()=>now,maxDimension:2048,uploadBytes:24*1024**2,
    load:async url=>{requests.push(url);return new THREE.Texture()}})
  const target=new THREE.MeshStandardMaterial();deferred.register(target,'map','colour',[1,1,0,0])
  const close=new Map([['colour',{priority:1,full:true,pixels:2200}]])
  now=0;deferred.update(close,()=>{},()=>{},true)
  for(let i=0;i<15;i++){deferred.update(close,()=>{},()=>{});await tick()}
  assert(requests.some(url=>url.endsWith('-1024.png')));assert(!requests.some(url=>url.endsWith('-2048.png')))
  now=400;for(let i=0;i<15;i++){deferred.update(close,()=>{},()=>{});assert(deferred.stats.frameUploadBytes<=24*1024**2);await tick()}
  assert(requests.some(url=>url.endsWith('-2048.png')))
  deferred.setBudgets(96*1024**2,64*1024**2,{maxDimension:1024,normalMaxDimension:256,uploadBytes:8*1024**2})
  assert(target.map,'resident preview must remain visible while a lower detail tier is loaded')
  for(let i=0;i<15;i++){deferred.update(close,()=>{},()=>{},true);await tick()}
  assert(deferred.stats.fullBytes<=cost(1024));deferred.dispose();target.dispose();assert.equal(close.size,1,'disposing the pool must not mutate its caller-owned demand map')
  console.log('PASS 2K promotions wait for camera settlement; budget/quality downgrades release large tiers and retain the preview')

  const tinyRequests=[],tiny=new SourceTextureResidency({colour:images.colour},new AbortController().signal,{fullBudgetBytes:cost(256),load:async url=>{tinyRequests.push(url);return new THREE.Texture()}})
  for(let i=0;i<15;i++){tiny.update(close,()=>{},()=>{});await tick()}
  assert(tinyRequests.some(url=>url.endsWith('-256.png')));assert(!tinyRequests.some(url=>url.endsWith('-512.png')));tiny.dispose()
  console.log('PASS a small detail budget admits a smaller source tier instead of starving the whole image')

  const folder=process.env.SOURCE_SCENE_ROOT||path.join(root,'public/scene/trench'),read=url=>JSON.parse(fs.readFileSync(path.join(folder,url),'utf8'))
  const top=read('manifest.json');assert(top.geometry.textureLodUrl,'active scene must use the complete display-tier catalog')
  const native=read(top.geometry.originalUrl),stream=read(top.geometry.streamingUrl),catalog=read(top.geometry.textureLodUrl)
  const sha=url=>crypto.createHash('sha256').update(fs.readFileSync(path.join(folder,url))).digest('hex')
  const bound=applyTextureDisplayLods(catalog,{...native.textures,...stream.textures},sha(top.geometry.originalUrl),sha(top.geometry.streamingUrl))
  assert.equal(Object.keys(bound).length,1615)
  for(const image of Object.values(bound))for(const level of image.levels){
    const file=fs.readFileSync(path.join(folder,level.url));assert.equal(file.length,level.bytes);assert.equal(crypto.createHash('sha256').update(file).digest('hex'),level.sha256)
    assert.equal(file.readUInt32BE(16),level.width);assert.equal(file.readUInt32BE(20),level.height)
    assert(Math.max(level.width,level.height)<=(image.role==='normal'?1024:2048))
  }
  assert.throws(()=>applyTextureDisplayLods({...catalog,sourceManifestSha256:'wrong'},bound,'native','stream'),/版本不一致/)
  const invalid=structuredClone(catalog),first=Object.keys(invalid.textures)[0];invalid.textures[first].levels[0].url='../escape.png'
  assert.throws(()=>applyTextureDisplayLods(invalid,bound,catalog.sourceManifestSha256,catalog.streamingManifestSha256),/路径异常/)
  material.dispose();normal.dispose()
  console.log('PASS every actual display tier has matching native/stream bindings, PNG size/hash and safe URL; invalid catalogs fail closed')
}
main().catch(error=>{console.error(error);process.exitCode=1})
