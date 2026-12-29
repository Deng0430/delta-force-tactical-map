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

  const flashpoint=new TrenchScene('flashpoint')
  globalThis.fetch=async url=>{
    assert(String(url).startsWith('/scene/flashpoint/'))
    return new Response(await fs.promises.readFile(path.join(root,'public',String(url))))
  }
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture({width:2048,height:2048})
  const warehouseWalk=new ExplorerCamera(camera,new Element(),target,flashpoint.explorationFloor,()=>{},()=>{},
    (from,to)=>flashpoint.collision.move(from,to,flashpoint.exaggeration))
  try {
    flashpoint.setMajorEvent(true)
    await flashpoint.load(()=>{},new AbortController().signal)
    const {collision}=flashpoint
    const phase=()=>{
      flashpoint.update(camera,true,()=>{})
      const visible=new Set()
      flashpoint.root.traverseVisible(o=>{if(o.userData.phase)visible.add(o.userData.phase)})
      return [...visible]
    }
    const c1=[-120.87768977337798,170.00786732696562]
    const pick=point=>{
      const origin=point.clone().add(new THREE.Vector3(3,60,2))
      return flashpoint.raycastSurface(new THREE.Ray(origin,point.clone().sub(origin).normalize()))
    }
    const pit=flashpoint.toWorld(...c1)
    assert.deepEqual(phase(),['event'])
    near(pit.y,-101.14)
    assert(collision.floorBelow(213,-29,-72,-130)<-99)
    const revision=flashpoint.displayRevision
    flashpoint.setMajorEvent(false)
    assert.equal(flashpoint.displayRevision,revision+1)
    assert.deepEqual(phase(),['standard'])
    const floor=flashpoint.toWorld(...c1)
    near(floor.y,-77.5)
    near(pick(floor).distanceTo(floor),0)
    near(collision.floorBelow(213,-29,-72,-130),-77.5)
    near(collision.floorBelow(213,-29,0,-130),-58.67)
    // Inside the axis-aligned bounds, but outside the rotated deck itself.
    const outside=flashpoint.toLatLng(new THREE.Vector3(235,0,-33))
    near(flashpoint.toWorld(...outside).y,flashpoint.sampleDisplayHeight(235,-33))
    flashpoint.setExaggeration(1.5)
    near(flashpoint.placementHeight(floor.x,floor.z),floor.y*1.5)
    near(flashpoint.toWorld(...c1,2).y,floor.y*1.5+2)
    near(pick(flashpoint.toWorld(...c1)).y,floor.y*1.5)
    flashpoint.setExaggeration(1)
    target.set(213,0,-34);place(213,-72,-29);warehouseWalk.enter();warehouseWalk.setBearing(90)
    key('keydown','KeyW')
    for(let i=0;i<86;i++)warehouseWalk.update(1/60)
    key('keyup','KeyW')
    near(camera.position.x,206.55);near(camera.position.y,-77.5+EXPLORER_EYE_HEIGHT)
    warehouseWalk.exit()
    flashpoint.setMajorEvent(true)
    assert.deepEqual(phase(),['event'])
    near(flashpoint.toWorld(...c1).y,pit.y)
    near(pick(pit).distanceTo(pit),0)
    assert(collision.floorBelow(213,-29,-72,-130)<-99)
    place(213,-97,-29);warehouseWalk.enter();warehouseWalk.setBearing(90)
    near(camera.position.y,-101.14+EXPLORER_EYE_HEIGHT)
    assert.equal(flashpoint.setMajorEvent(false,camera.position),true)
    near(camera.position.y,-77.5+EXPLORER_EYE_HEIGHT)
    key('keydown','KeyW')
    for(let i=0;i<60;i++)warehouseWalk.update(1/60)
    key('keyup','KeyW')
    near(camera.position.x,208.5);near(camera.position.y,-77.5+EXPLORER_EYE_HEIGHT)
    const clearOfDeck=new THREE.Vector3(235,-98,-33)
    flashpoint.setMajorEvent(true)
    assert.equal(flashpoint.setMajorEvent(false,clearOfDeck),false)
    near(clearOfDeck.y,-98)
    flashpoint.setMajorEvent(true)
    const aboveDeck=new THREE.Vector3(213,-60,-29)
    assert.equal(flashpoint.setMajorEvent(false,aboveDeck),false)
    near(aboveDeck.y,-60)
    console.log('PASS Flashpoint C1 switches warehouse/crater geometry, walk collision, annotation height and ground picking')
  } finally {
    warehouseWalk.dispose();flashpoint.dispose();globalThis.fetch=originalFetch;THREE.TextureLoader.prototype.loadAsync=loadImage
  }

  const skyport=new TrenchScene('skyport')
  globalThis.fetch=async url=>{
    assert(String(url).startsWith('/scene/skyport/'))
    return new Response(await fs.promises.readFile(path.join(root,'public',String(url))))
  }
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture({width:2048,height:2048})
  const tunnelWalk=new ExplorerCamera(camera,new Element(),target,skyport.explorationFloor,()=>{},()=>{},
    (from,to)=>skyport.collision.move(from,to,skyport.exaggeration))
  try {
    await skyport.load(()=>{},new AbortController().signal)
    const walkThrough=(bearing,frames,road=false)=>{
      tunnelWalk.setBearing(bearing)
      key('keydown','KeyW')
      for(let i=0;i<frames;i++){
        tunnelWalk.update(1/60)
        if(!road)continue
        const {x,y,z}=camera.position
        const deck=skyport.collision.floorBelow(x,z,0,-8)
        assert.notEqual(deck,null,'missing tunnel road')
        near(y,deck+EXPLORER_EYE_HEIGHT,.55)
      }
      key('keyup','KeyW')
    }
    // The pedestrian underpass entrance must remain open in both directions.
    target.set(163.75,0,-110);place(163.75,8,-96);tunnelWalk.enter()
    walkThrough(0,360)
    assert(camera.position.z < -122)
    near(camera.position.y,2.1)
    walkThrough(180,360)
    assert(camera.position.z > -97)
    near(camera.position.y,5.04)
    tunnelWalk.exit()
    // The coarser heightfield once ramped several metres above the road
    // before the native cut began. Check both carriageways and the return.
    for(const z of [-302,-306,-312,-318]){
      place(540,1,z);target.set(560,0,z-6);tunnelWalk.enter()
      walkThrough(-73,420,true)
      assert(camera.position.x>569)
      walkThrough(107,420,true)
      assert(camera.position.x<541)
      tunnelWalk.exit()
    }
    assert(skyport.isTerrainOpening(554,-313.3))
    assert(!skyport.isTerrainOpening(545,-313.3))
    assert(!skyport.isTerrainOpening(560,-313.3))
    console.log('PASS Skyport pedestrian underpass and both road tunnel carriageways remain traversable without a terrain ramp')
  } finally {
    tunnelWalk.dispose();skyport.dispose();globalThis.fetch=originalFetch;THREE.TextureLoader.prototype.loadAsync=loadImage
  }

  const stormeye=new TrenchScene('stormeye')
  globalThis.fetch=async url=>{
    assert(String(url).startsWith('/scene/stormeye/'))
    return new Response(await fs.promises.readFile(path.join(root,'public',String(url))))
  }
  THREE.TextureLoader.prototype.loadAsync=async()=>new THREE.Texture({width:2048,height:2048})
  const dockWalk=new ExplorerCamera(camera,new Element(),target,stormeye.explorationFloor,()=>{},()=>{},
    (from,to)=>stormeye.collision.move(from,to,stormeye.exaggeration))
  try {
    await stormeye.load(()=>{},new AbortController().signal)
    stormeye.root.updateMatrixWorld(true)
    // Query the drawn batches independently of the collision index. A walk
    // through an opaque panel would still be a broken entrance.
    const visibleWall=(a,b)=>{
      const ray=new THREE.Raycaster(a,b.clone().sub(a).normalize(),.02,a.distanceTo(b)-.02)
      return ray.intersectObject(stormeye.root,true).length>0
    }
    // D1 is under the island. A wall-cut or floor fallback must not send
    // the camera to the terrain above, even for one frame at a threshold.
    const eye=-69.2+EXPLORER_EYE_HEIGHT
    const cross=(x,z,u,v,rise=0)=>{
      const start=new THREE.Vector3(x,eye,z),end=new THREE.Vector3(u,eye,v)
      const route=`Stormeye D1 (${x},${z}) -> (${u},${v})`
      assert(!stormeye.collision.occludes(start,end),route+' blocked sight line')
      assert(!visibleWall(start,end),route+' blocked by rendered geometry')
      target.copy(end);camera.position.copy(start);dockWalk.enter()
      dockWalk.setBearing(Math.atan2(x-u,z-v)*180/Math.PI)
      dockWalk.setStick(0,1)
      const frames=Math.round(start.distanceTo(end)*60/4.5)
      for(let i=0;i<frames;i++){
        dockWalk.update(1/60)
        const y=camera.position.y
        assert(y>eye-.2 && y<eye+rise+.2,route+' lost the underground floor: '+y)
      }
      assert(Math.hypot(camera.position.x-u,camera.position.z-v)<.12,route+' blocked passage')
      dockWalk.exit()
    }
    for (const [x,z,u,v,rise] of [
      // Northern and southern doors, plus both double-door side corridors.
      [-18.25,-303,-18.25,-292],[34.57,-303,34.57,-292],
      [-2.39,-233,-2.39,-223.4],[18.91,-233,18.91,-223.4],
      [-24.57,-285,-24.57,-273.7],[40.87,-285,40.87,-273.7],
      // Side entrances and the two outer approaches from the north.
      [-34,-239.5,-23,-239.5],[50,-239.5,39,-239.5],
      [-27.4,-301.4,-27.4,-295.9],[45.95,-301.4,45.95,-295.9],
      [-34,-286,-27.3,-286],
      // Waterway connections, west stair and south-east driveway.
      [73,-223,77,-223],[-61,-245,-55,-245],[-61,-296,-55,-296,1],
      [71,-294.5,77,-294.5],[71,-265,77,-265],[52,-202.8,58,-202.8],
    ]){
      cross(x,z,u,v,rise);cross(u,v,x,z,rise)
    }
    // Solid walls immediately beside the north and west portals still block.
    for(const [x,z,u,v] of [[-15,-301,-15,-296],[-34,-243,-25,-243]]){
      const a=new THREE.Vector3(x,eye,z),b=new THREE.Vector3(u,eye,v)
      assert(stormeye.collision.occludes(a,b))
      assert(visibleWall(a,b))
      assert(stormeye.collision.move(a,b).distanceTo(b)>2)
    }
    console.log('PASS Stormeye D1: 17 bidirectional underground routes, continuous floors and adjacent solid walls')
  } finally {
    dockWalk.dispose();stormeye.dispose();globalThis.fetch=originalFetch;THREE.TextureLoader.prototype.loadAsync=loadImage
  }
}

main().catch(error=>{console.error(error);process.exitCode=1})
