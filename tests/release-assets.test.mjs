import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, rmSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { forbidden } from '../scripts/check-publish.mjs'
import { sceneInventory,copyTrenchReleasePublic } from '../apps/3d/scripts/trenchReleaseAssets.ts'
import { THREE_MAP_IDS } from '../apps/3d/src/config/mapSceneRegistry.ts'
import calibration from '../apps/3d/src/config/mapMetricCalibration.json' with {type:'json'}
import scenes from '../apps/3d/scene-assets.lock.json' with {type:'json'}

function fixture(t) {
  const temp=realpathSync(mkdtempSync(path.join(os.tmpdir(),'map-release-check-')))
  t.after(()=>{
    assert.equal(path.dirname(realpathSync(temp)),realpathSync(os.tmpdir()))
    assert.match(path.basename(temp),/^map-release-check-[\w-]+$/)
    rmSync(temp,{recursive:true})
  })
  const pub=path.join(temp,'public'),root=path.join(pub,'scene'),out=path.join(temp,'dist')
  function write(rel,data) {
    const file=path.join(root,rel)
    mkdirSync(path.dirname(file),{recursive:true})
    writeFileSync(file,Buffer.isBuffer(data)?data:JSON.stringify(data))
  }
  function blob(size) {
    const data=Buffer.alloc(size,21)
    return {encoding:'gzip-base64',data:gzipSync(data).toString('base64'),rawBytes:size,sha256:createHash('sha256').update(data).digest('hex')}
  }
  const webp=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64')
  for (const mapId of THREE_MAP_IDS) {
    const folder=mapId==='trench'?'trench/compact/':mapId+'/'
    const metersPerMapUnit=calibration.maps[mapId].worldExtentXYcm[0]/50/256
    write(folder+'manifest.json',{mapId,registration:'calibrated',version:1,metersPerMapUnit,stats:{rawBytes:48},
      terrain:{width:2,height:2,step:metersPerMapUnit*256,url:'height.json',textureUrl:'ground.webp'},
      geometry:{url:'models.json',additionalUrls:['models-1.json'],meshes:[{}],colorAtlas:{colorUrl:'color.webp'}}})
    write(folder+'height.json',blob(16))
    write(folder+'models.json',blob(24))
    write(folder+'models-1.json',blob(24))
    write(folder+'color.webp',webp)
    write(folder+'ground.webp',webp)
  }
  write('trench/interactors/zipline-buffers-v1.json',blob(12))
  const vehicles={}
  for(const id of ['aav','ah64','assaultboat','attackboat','atv','f35','fsv','gtq35','ifv','lav-aa','littlebird','lsov','mbt','motorboat','orv','transport']) {
    vehicles[id]={url:id+'.json',indexCount:3,indexType:'uint16',indexOffset:24}
    write('vehicles/'+id+'.json',blob(30))
  }
  write('vehicles/manifest.json',{version:1,vehicles})
  return {root,pub,out,write,blob}
}

test('a model-free checkout can build; a full installer requires every referenced file',async t=>{
  const {root,pub,out,write}=fixture(t)
  write('ascent/models-2.json',{})
  write('vehicles/build-report.json',{})
  await copyTrenchReleasePublic(pub,out)
  assert.equal(sceneInventory(out+'/scene').length,THREE_MAP_IDS.size*6+18)
  assert(!existsSync(out+'/scene/ascent/models-2.json'))
  assert(!existsSync(out+'/scene/vehicles/build-report.json'))
  rmSync(root+'/ascent/models-1.json')
  assert.throws(()=>sceneInventory(root),/models-1/)
  await copyTrenchReleasePublic(pub,out+'-flat',pub,false)
  assert(!existsSync(out+'-flat/scene'))
})
test('a corrupt block, incorrect map registration and escaping resource URL fail closed', t=>{
  const {root,write,blob}=fixture(t)
  write('trench/compact/models.json',{...blob(24),sha256:'wrong'})
  assert.throws(()=>sceneInventory(root),/校验/)
  write('trench/compact/models.json',blob(24))
  const file='trench/compact/manifest.json'
  const m=JSON.parse(readFileSync(path.join(root,file)))
  write(file,{...m,metersPerMapUnit:1})
  assert.throws(()=>sceneInventory(root),/标定/)
  m.geometry.url='../private.json'
  write(file,m)
  assert.throws(()=>sceneInventory(root),/无效/)
})
test('the published scene lock matches all and only the runtime catalog',()=>{
  const root=fileURLToPath(new URL('../apps/3d/public/scene/',import.meta.url))
  const assets=sceneInventory(root)
  assert.deepEqual(Object.fromEntries(assets.map(({path,sha256})=>[path,sha256])),scenes)
  for(const {path} of assets) assert(!forbidden('apps/3d/public/scene/'+path,scenes),path)
})
test('a forced stage cannot bypass publication checks',()=>{
  for(const file of ['apps/3d/public/scene/trench/manifest.json','apps/3d/public/scene/trench/closeup/geometry.json',
    'apps/3d/public/scene/vehicles/mbt-evidence.json','apps/2d/public/scene/ascent/manifest.json',
    'runtime/3d/vehicles/manifest.json','other/raw.umap','signing.properties','apps/2d/dist-unified/index.html']) assert(forbidden(file,scenes),file)
  for(const file of ['trench/manifest.json','ascent/build-report.json','source/manifest.json','ascent/raw.umap'])
    assert(forbidden('apps/3d/public/scene/'+file,{[file]:'unexpected'}),file)
  for(const file of ['apps/3d/src/three/TrenchScene.ts','scripts/check-publish.mjs','apps/3d/src/config/trenchZiplines.json']) assert(!forbidden(file),file)
})
