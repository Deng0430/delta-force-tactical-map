const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..'),folder=path.join(root,'public/scene/trench')

async function main(){
  const {build}=await import('rolldown'),THREE=await import('three')
  const out=path.join(root,'tmp/tests-passages/runtime.mjs')
  fs.mkdirSync(path.dirname(out),{recursive:true})
  await build({input:'passage-runtime',external:id=>id==='three'||id.startsWith('three/'),plugins:[{
    name:'passage-runtime',resolveId:id=>id==='passage-runtime'?'\0passage-runtime':null,
    load:id=>id==='\0passage-runtime'?['TrenchScene','TerrainOpenings','ExplorerCamera'].map(name=>
      'export * from '+JSON.stringify(path.join(root,'src/three',name+'.ts').replaceAll('\\','/'))).join('\n'):null,
  }],output:{file:out,format:'esm'},logLevel:'silent'})
  const {TrenchScene,TerrainOpenings,ExplorerCamera,EXPLORER_EYE_HEIGHT}=await import(pathToFileURL(out).href)
  const openingsData=JSON.parse(fs.readFileSync(path.join(root,'src/config/trenchTerrainOpenings.json'),'utf8'))
  assert.equal(openingsData.openCells,2776)
  const openings=new TerrainOpenings(openingsData.rows)
  const one=new TerrainOpenings([[1,1,2]])
  for(const lod of [1,2,4]){
    const geo=new THREE.PlaneGeometry(4,4,4/lod,4/lod)
    geo.rotateX(-Math.PI/2);geo.translate(2,0,2)
    const positions=geo.getAttribute('position')
    for(let i=0;i<positions.count;i++)positions.setY(i,positions.getX(i)*.2+positions.getZ(i)*.1)
    one.cut(geo,0,0,4/lod,4/lod,lod)
    const terrain=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}))
    const ray=(x,z)=>new THREE.Raycaster(new THREE.Vector3(x,5,z),new THREE.Vector3(0,-1,0)).intersectObject(terrain)
    assert.equal(ray(1.5,1.5).length,0)
    for(const [x,z] of [[.5,.5],[1.5,.5],[2.5,1.5],[1.5,2.5],[3.5,3.5]])assert(Math.abs(ray(x,z)[0].point.y-(.2*x+.1*z))<1e-6)
    geo.dispose();terrain.material.dispose()
  }
  console.log('PASS exact 1m entrance remains open at 1/2/4m ground LOD, with unchanged adjacent surfaces')

  // Use the actual compact scene, with its source mask and zipline supplement.
  const loadImage=THREE.TextureLoader.prototype.loadAsync
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture({width:2048,height:2048})
  const scene=new TrenchScene(), control=new AbortController(), originalFetch=globalThis.fetch
  globalThis.fetch=async (url,{signal}={})=>{
    const file=path.resolve(folder,String(url).replace(/^\/scene\/trench\//,''))
    assert(file.startsWith(folder+path.sep),`unexpected scene request: ${url}`)
    return new Response(await fs.promises.readFile(file,{signal}),{headers:{'Content-Type':'application/json'}})
  }
  globalThis.window=new EventTarget()
  globalThis.document=new EventTarget()
  globalThis.Element=class extends EventTarget {}
  const camera=new THREE.PerspectiveCamera(43,1,1,8000),target=new THREE.Vector3()
  const explorer=new ExplorerCamera(camera,new Element(),target,scene.explorationFloor,()=>{},()=>{},
    (from,to)=>scene.collision.move(from,to,scene.exaggeration))
  const key=(type,code)=>window.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{code}))
  const hold=(code,frames)=>{
    key('keydown',code)
    for(let i=0;i<frames;i++)explorer.update(1/60)
    key('keyup',code)
  }
  const toggleFlight=()=>{hold('Space',0);hold('Space',0)}
  const place=(x,y,z)=>{camera.position.set(x,y,z)}
  const near=(actual,expected,margin=.06)=>assert(Math.abs(actual-expected)<=margin,`expected ${expected} ± ${margin}, got ${actual}`)
  try {
    await scene.load(()=>{},control.signal)
    assert.equal(scene.manifest.mapId,'trench')
    assert.equal(scene.manifest.geometry.layers.props,28)
    assert.equal(scene.manifest.geometry.layers.sourceInstances,16805)
    for (const [name,count] of [['SM_M_Building_Residential_shed_04',7],['SM_H_Fence_MetalGuardRail_512_01',38]]) {
      assert.equal(scene.manifest.geometry.meshes.filter(m=>m.name===name).reduce((n,m)=>n+m.instances.count,0),count)
    }
    assert(scene.manifest.geometry.colorAtlas && !scene.manifest.geometry.originalUrl)
    const ziplineGroup=scene.root.getObjectByName('trench-source-ziplines')
    assert(ziplineGroup,'production scene must attach both restored ziplines')
    const ziplineNames=ziplineGroup.children.flatMap(mesh=>mesh.userData.componentNames)
    for(const name of ['BP_Interactor_DFMZipline_Type3_2','BP_Interactor_DFMZipline_Type5']){
      for(const part of ['GreenMesh1','RedMesh1','cable'])assert(ziplineNames.includes(`${name}:${part}`))
    }
    assert.equal(ziplineGroup.children.reduce((total,mesh)=>total+mesh.count*mesh.geometry.index.count/3,0),9888)
    scene.setMode('structure');assert(ziplineGroup.children.every(mesh=>mesh.material.wireframe))
    scene.setMode('height');assert(ziplineGroup.children.every(mesh=>mesh.material.transparent&&!mesh.material.depthWrite))
    scene.setMode('material');assert(ziplineGroup.children.every(mesh=>!mesh.material.wireframe&&mesh.material.depthWrite))
    console.log('PASS live source scene loads two zipline cables and four source mounts in all display modes')

    const b1=[-66.5,-150.5]
    const shaft=[-129.45,263.92]
    assert(openings.contains(...shaft)&&openings.contains(...b1))
    const down=(x,z)=>new THREE.Ray(new THREE.Vector3(x,180,z),new THREE.Vector3(0,-1,0))
    assert.equal(scene.raycastSurface(down(...shaft)),null)
    assert.equal(scene.raycastSurface(down(...b1)),null)
    assert(scene.raycastSurface(down(-124,263.92)))

    target.set(shaft[0],0,shaft[1]+15);place(shaft[0],55,shaft[1])
    const support=scene.collision.floorBelow(...shaft,55,scene.explorationBase)
    assert.notEqual(support,null)
    explorer.enter()
    near(camera.position.y,support+EXPLORER_EYE_HEIGHT)
    toggleFlight();assert.equal(explorer.mode,'fly')
    place(shaft[0],37,shaft[1])
    hold('ControlLeft',191)
    near(camera.position.x,shaft[0]);near(camera.position.z,shaft[1]);near(camera.position.y,.47)
    toggleFlight();assert.equal(explorer.mode,'walk')
    explorer.setBearing(-90);hold('KeyW',88)
    near(camera.position.x,-122.85);near(camera.position.y,.413)
    // Walk into the opposite tunnel wall from the same landing. It must not
    // be possible to walk through it just because the ground mask has a hole.
    place(shaft[0],.47,shaft[1]);explorer.setBearing(90);hold('KeyW',88)
    near(camera.position.x,-131.776,.1)
    console.log('PASS E shaft admits first-person entry to the landing, then the passage, but retains its solid wall')

    explorer.exit()
    target.set(b1[0],0,b1[1]+8);place(b1[0],30,b1[1])
    explorer.enter();near(camera.position.y,1.296)
    explorer.setBearing(-90);hold('KeyW',88)
    near(camera.position.x,-59.882,.12);near(camera.position.y,-1.873,.18)
    // Both storeys remain distinct when walking under continuous terrain.
    for(const [start,finish] of [[1.691,1.997],[-1.614,-1.645]]){
      place(-72,start,-151)
      explorer.setBearing(180);hold('KeyW',88)
      near(camera.position.z,-144.4,.15)
      near(camera.position.y,finish,.15)
    }
    console.log('PASS B1 opening and both underground levels remain traversable in the production scene')
  }finally{explorer.dispose();control.abort();scene.dispose();globalThis.fetch=originalFetch;THREE.TextureLoader.prototype.loadAsync=loadImage}

  const ascent=new TrenchScene('ascent')
  globalThis.fetch=async url=>{
    assert(String(url).startsWith('/scene/ascent/'))
    return new Response(await fs.promises.readFile(path.join(root,'public',String(url))))
  }
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture({width:2048,height:2048})
  const walk=new ExplorerCamera(camera,new Element(),target,ascent.explorationFloor,()=>{},()=>{},
    (from,to)=>ascent.collision.move(from,to,ascent.exaggeration))
  try {
    await ascent.load(()=>{},new AbortController().signal)
    const traverse=(x,y,z,bearing,frames)=>{
      place(x,y,z);target.set(x,0,z-5);walk.enter();walk.setBearing(bearing)
      let opening=false
      key('keydown','KeyW')
      for(let i=0;i<frames;i++){
        walk.update(1/60)
        opening ||= ascent.isTerrainOpening(camera.position.x,camera.position.z)
        assert(camera.position.y>15 && camera.position.y<33,'no fall into void or snap to mountain')
      }
      key('keyup','KeyW')
      assert(opening)
      const end=camera.position.clone()
      walk.exit()
      return end
    }
    const end=traverse(406,25,121,-90,400)
    assert(end.x>433 && end.y+10<ascent.sampleDisplayHeight(end.x,end.z))
    assert(traverse(434,24,121,90,395).x<409)
    assert(traverse(590,35,173,0,310).z<153)
    console.log('PASS Ascent C cave: walk under the mountain, return and enter from the southeast')
  } finally {
    walk.dispose();ascent.dispose();globalThis.fetch=originalFetch;THREE.TextureLoader.prototype.loadAsync=loadImage
  }
}

main().catch(error=>{console.error(error);process.exitCode=1})
