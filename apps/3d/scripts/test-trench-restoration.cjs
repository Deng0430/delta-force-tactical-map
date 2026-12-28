const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')
const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'))
const top=read('public/scene/trench/manifest.json'),current=read('public/scene/trench/'+top.geometry.originalUrl),report=read('docs/trench-restoration-audit.json'),before=report.preservation
const cache=new Map(),buffer=url=>{if(!cache.has(url)){const e=JSON.parse(fs.readFileSync(path.join(folder,url),'utf8'));cache.set(url,zlib.gunzipSync(Buffer.from(e.data,'base64')))}return cache.get(url)}
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
let preserved=0
for(const mesh of current.meshes){
  const old=before.staticMeshes[mesh.id];if(!old)continue
  assert.equal(mesh.name,old.name);assert.equal(mesh.asset,old.asset)
  const raw=buffer(mesh.url),matrices=Buffer.concat(mesh.placements.map(p=>raw.subarray(p.instances.byteOffset,p.instances.byteOffset+p.instances.count*64)))
  assert.equal(hash(matrices),old.matricesSha256,mesh.id)
  preserved++
}
const props=read('resources/pc-1.101.37119.18/maps/trench-detail-audit/prop-models.json')
for(const old of before.sourceComponents){
  const now=props.instances.find(c=>c.id===old.id);assert(now)
  for(const key of ['id','asset','actor','component_name','matrix_blender'])assert.deepEqual(now[key],old[key])
}
assert.equal(preserved,984);assert.equal(before.sourceComponents.length,13)
console.log(`PASS ${preserved} static instance-matrix hashes and thirteen original prop source transforms/names preserved`)
for(const [type,count] of [['BP_SceneAAGun_C',2],['BP_SceneAAGun_LD3000_C',3],['BP_SceneShoreGun_C',2]]){
  const instances=props.instances.filter(i=>i.kind===type);assert.equal(instances.length,count)
  for(const i of instances){assert.equal(i.runtime_mesh_binding.property,'NormalMeshPath');assert.equal(i.component_name,'WeaponDisplayMesh');assert(current.meshes.some(m=>m.id==='prop:'+i.mesh_id))}
}
assert.equal(props.unresolved.length,0)
const ammo=props.instances.filter(i=>i.kind==='BP_AmmoBox_C')
assert.equal(ammo.length,8);assert.equal(props.instances.length,28)
assert(ammo.every(i=>i.asset==='/Game/Environment/Props/HAAVK/IceLand/SM_H_IceLand_Props_ammunition_01'))
assert.equal(current.stats.instances,16805);assert.equal(current.meshes.length,990)
assert.equal(current.materials.filter(m=>m.restoration==='unresolved-neutral').length,0)
assert(current.materials.filter(m=>m.map).length>550)
for(const mesh of current.meshes.filter(m=>m.id.startsWith('prop:'))){
  assert(!mesh.placements.some(p=>p.materials.some(id=>current.materials.find(m=>m.id===id).asset.includes(':unresolved'))))
}
const glass=current.materials.find(m=>m.asset.endsWith('/heavy_machine_gun_glass'))
assert(glass.transparent&&glass.opacity>0&&glass.opacity<1)
const leaf=current.materials.find(m=>m.asset.endsWith('/MI_TR_SpruceDead_Burned_22m_Leaf_HD'))
assert(leaf.map&&leaf.alphaTest>0&&leaf.sourceOpacityMask.format==='PF_BC4')
console.log('PASS all 28 native props include eight source ammo boxes; real face/material slots replace all neutral source gaps')
