/* Exercise the production projection, ground/model layer and explorer camera.
 * DOM/Leaflet objects are small stand-ins; actual Three geometry and shipped
 * buffers are used. Browser screenshots separately verify the original UI. */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { pathToFileURL } = require('node:url')
const ROOT = path.resolve(__dirname,'..')

class ElementStub extends EventTarget {
  style = { transform: 'translate3d(10px,20px,0px)' }
  isConnected = true
  classNames = new Set()
  classList = {
    add: (...names) => names.forEach(name => this.classNames.add(name)),
    remove: (...names) => names.forEach(name => this.classNames.delete(name)),
    contains: name => this.classNames.has(name),
    toggle: (name, force) => {
      const enabled = force === undefined ? !this.classNames.has(name) : Boolean(force)
      if (enabled) this.classNames.add(name)
      else this.classNames.delete(name)
      return enabled
    },
  }
  closest() { return null }
  focus() {}
  getBoundingClientRect() { return { left:0,top:0,width:1000,height:625 } }
}
globalThis.Element = ElementStub
globalThis.window = new EventTarget()
globalThis.document = new EventTarget()
document.hidden = false; document.pointerLockElement = null
document.exitPointerLock = () => { document.pointerLockElement = null }
class Point {
  constructor(x,y) { this.x=x;this.y=y }
  clone(){return new Point(this.x,this.y)}
}
class LatLng {
  constructor(lat,lng){this.lat=lat;this.lng=lng}
  clone(){return new LatLng(this.lat,this.lng)}
}
const handler = (enabled=true) => ({ value:enabled, enabled(){return this.value},enable(){this.value=true},disable(){this.value=false} })
class MapStub {
  _rotate=true;_loaded=true;center=new LatLng(-128,128); zoom=3; bearing=0; events=[];layers=[];listeners=new Map();container=new ElementStub();pane=new ElementStub()
  dragging=handler();scrollWheelZoom=handler();doubleClickZoom=handler();touchZoom=handler();boxZoom=handler();keyboard=handler(false)
  getSize(){return new Point(1000,625)}
  getCenter(){return this.center}
  getZoom(){return this.zoom}
  getBearing(){return this.bearing}
  setBearing(value){this.bearing=value;return this}
  setView(center,zoom){this.center=Array.isArray(center)?new LatLng(...center):center;if(zoom!=null)this.zoom=zoom;return this}
  flyTo(...args){return this.setView(...args)} panTo(...args){return this.setView(...args)}
  setZoom(zoom){this.zoom=zoom;return this}zoomIn(){this.zoom++;return this}zoomOut(){this.zoom--;return this}
  panBy(){return this}fitBounds(){return this}flyToBounds(){return this}getBoundsZoom(){return 3}
  latLngToLayerPoint(value){return new Point(value.lng||0,value.lat||0)}
  latLngToContainerPoint(value){return this.latLngToLayerPoint(value)}
  layerPointToLatLng(value){return new LatLng(value.y,value.x)}containerPointToLatLng(value){return this.layerPointToLatLng(value)}
  containerPointToLayerPoint(value){return value}layerPointToContainerPoint(value){return value}_latLngToNewLayerPoint(value){return this.latLngToLayerPoint(value)}
  getContainer(){return this.container}getPane(){return this.pane}
  eachLayer(callback){this.layers.slice().forEach(callback)}
  on(name,callback){if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(callback);return this}
  off(name,callback){this.listeners.get(name)?.delete(callback);return this}
  fire(name,event={}){this.events.push([name,event]);this.listeners.get(name)?.forEach(callback=>callback(event));return this}
}
function key(code,type='keydown',extra={}){
  const event=new Event(type,{cancelable:true});Object.assign(event,{code,key:code==='Space'?' ':code.replace(/^Key/,''),repeat:false,ctrlKey:false,metaKey:false,altKey:false,...extra});window.dispatchEvent(event);return event
}

async function main(){
  const {build}=await import('rolldown'),THREE=await import('three')
  const output=path.join(ROOT,'tmp/tests-shared-three-ui/runtime.mjs');await fs.mkdir(path.dirname(output),{recursive:true})
  await build({input:'shared-three-tests',external:id=>id==='three'||id.startsWith('three/'),plugins:[{
    name:'entry',resolveId:id=>id==='shared-three-tests'?'\0shared-three-tests':null,
    load:id=>id==='\0shared-three-tests'?['LeafletThreeProjection','ExplorerCamera','ThreeGroundLayer','ThreeRegionBoundaries','RenderScheduler'].map(name=>`export {${name}} from ${JSON.stringify(path.join(ROOT,'src/three',name+'.ts').replaceAll('\\','/'))}`).join('\n')+`\nexport {CUSTOM_VEHICLES} from ${JSON.stringify(path.join(ROOT,'src/config/customVehicles.ts').replaceAll('\\','/'))}`:null,
  }],output:{file:output,format:'esm'},logLevel:'silent'})
  const {LeafletThreeProjection,ExplorerCamera,ThreeGroundLayer,ThreeRegionBoundaries,RenderScheduler,CUSTOM_VEHICLES}=await import(pathToFileURL(output).href)
  let checks=0
  const test=async(name,run)=>{await run();checks++;console.log('PASS',name)}
  const terrain={exaggeration:1,toWorld:(lat,lng,lift=0)=>new THREE.Vector3((lng-128)*4.6875,lift,(-lat-128)*4.6875),toLatLng:p=>[-p.z/4.6875-128,p.x/4.6875+128],raycastSurface:ray=>ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3())}
  const camera=new THREE.PerspectiveCamera(43,1.6,1,8000),target=new THREE.Vector3()
  camera.position.set(300,500,600);camera.lookAt(target);camera.updateMatrixWorld()
  const map=new MapStub(), nativeProject=map.latLngToLayerPoint, nativeZoom=map.getZoom, nativeBearing=map.setBearing
  let iconUpdates=0, focusCalls=0, zoomFactor=0, bearingSet=0
  const icon={immutable:'original-2d-icon'}, marker={options:{},update(){iconUpdates++},icon}
  const polygon={options:{fill:true},_projectLatlngs(){},_reset(){},_path:{}}
  map.layers.push(marker,polygon)
  const adapter=new LeafletThreeProjection(map,{camera,terrain,target,
    focus(lat,lng,distance){focusCalls++;const next=terrain.toWorld(lat,lng),offset=camera.position.clone().sub(target);if(distance!=null)offset.setLength(distance);target.copy(next);camera.position.copy(target).add(offset);camera.lookAt(target)},
    bearing:()=>34,setBearing:value=>{bearingSet=value},zoom:factor=>{zoomFactor=factor},invalidate(){}})

  await test('original Leaflet icon/menu objects are retained while ground projection round-trips through the actual camera',()=>{
    for(const ll of [[-128,128],[-118,138],[-140,110]]){
      const pixel=map.latLngToContainerPoint(ll),back=map.containerPointToLatLng(pixel)
      assert(Math.abs(back.lat-ll[0])<.15&&Math.abs(back.lng-ll[1])<.15)
    }
    assert.equal(marker.icon,icon);assert(iconUpdates>0);assert.equal(map._rotate,false)
    assert.equal(map.dragging.enabled(),false);assert.equal(map.getBearing(),34)
  })
  await test('shared 2D zoom, compass and locate commands operate the 3D camera adapter',()=>{
    map.zoomIn();assert.equal(zoomFactor,.5);map.zoomOut();assert.equal(zoomFactor,2)
    map.setBearing(75);assert.equal(bearingSet,75)
    map.flyTo([-120,135],4.4);assert.equal(focusCalls,1);assert(camera.position.distanceTo(target)>50)
    camera.updateMatrixWorld();adapter.update()
    const calls=map.events.filter(([type])=>type==='rotate').length
    adapter.update();adapter.update();assert.equal(map.events.filter(([type])=>type==='rotate').length,calls)
  })
  await test('boundaries are terrain-densified and clipped at the camera near plane; only the original point icons own interactions',()=>{
    camera.position.set(0,1.7,0);camera.lookAt(0,1.7,-100);camera.updateMatrixWorld()
    const result=[],bounds={extend:p=>{assert(Number.isFinite(p.x)&&Number.isFinite(p.y))}}
    polygon._projectLatlngs([new LatLng(-140,110),new LatLng(-110,110),new LatLng(-110,140),new LatLng(-140,140)],result,bounds)
    assert(result.length&&result[0].length>4)
    const css=require('node:fs').readFileSync(path.join(ROOT,'src/styles/three.css'),'utf8')
    assert(/\.demo-map-capture,[\s\S]*?pointer-events:none !important/.test(css))
    const source=require('node:fs').readFileSync(path.join(ROOT,'src/components/ThreeMapView.tsx'),'utf8')
    assert(!source.includes('ThreeTacticalLayer'));assert(!source.includes('scene-controls'));assert(source.includes('LeafletThreeProjection'))
  })
  await test('leaving 3D restores native 2D projection methods, pane transforms and the exact prior gesture states',()=>{
    adapter.dispose();adapter.dispose()
    assert.equal(map.latLngToLayerPoint,nativeProject);assert.equal(map.getZoom,nativeZoom);assert.equal(map.setBearing,nativeBearing)
    assert.equal(map._rotate,true);assert(map.dragging.enabled());assert.equal(map.keyboard.enabled(),false)
    assert.equal(map.pane.style.transform,'translate3d(10px,20px,0px)')
  })
  await test('first-person regions keep pixel-width colored strokes, dark outlines, terrain depth and cached geometry',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const original={options:{className:'demo-map-capture',color:'#01ff84',opacity:.9,dashArray:'0'},getLatLngs:()=>[[new LatLng(0,0),new LatLng(0,3),new LatLng(-3,3),new LatLng(-3,0)]]}
    map.layers=[original]
    let revision=0
    const regions=new ThreeRegionBoundaries(map,scene,(lat,lng)=>new THREE.Vector3(lng*4.6875,5+revision,-lat*4.6875),()=>String(revision))
    regions.update(false);assert.equal(regions.group.visible,false)
    regions.update(true);assert.equal(regions.group.children.length,2)
    const [outline,line]=regions.group.children,geometry=line.geometry
    assert(line.material.depthTest);assert.equal(line.material.depthWrite,false)
    assert(outline.material.depthTest);assert.equal(outline.material.depthWrite,false)
    assert.equal(line.material.worldUnits,false);assert.equal(line.material.linewidth,2.5)
    assert.equal(outline.material.linewidth,4.5);assert(outline.renderOrder<line.renderOrder)
    assert.equal(line.material.color.getHexString(),'01ff84');assert.equal(line.material.opacity,.9)
    assert(line.material.fog);assert(line.material.alphaToCoverage);assert(!line.material.dashed)
    assert(!line.material.fragmentShader.includes('smoothstep(30.0, 140.0'))
    assert(geometry.getAttribute('instanceStart').count>16)
    assert.equal(geometry.getAttribute('instanceStart').getY(1),5)
    const last=geometry.getAttribute('instanceEnd'),first=geometry.getAttribute('instanceStart')
    assert.equal(last.getX(last.count-1),first.getX(0));assert.equal(last.getZ(last.count-1),first.getZ(0))
    const hits=[];line.raycast(null,hits);outline.raycast(null,hits);assert.equal(hits.length,0)
    line.onBeforeRender({getViewport:value=>value.set(0,0,900,600)})
    assert.deepEqual(line.material.resolution.toArray(),[900,600])
    line.onBeforeRender({getViewport:value=>value.set(0,0,450,300)})
    assert.deepEqual(line.material.resolution.toArray(),[450,300]);assert.equal(line.material.linewidth,2.5)
    regions.update(true);assert.equal(regions.group.children[1].geometry,geometry)
    let released=0;geometry.addEventListener('dispose',()=>released++)
    revision++;regions.update(true);assert.notEqual(regions.group.children[1].geometry,geometry);assert.equal(released,1)
    assert.equal(regions.group.children[1].geometry.getAttribute('instanceStart').getY(1),6)
    regions.update(false);assert.equal(regions.group.visible,false)
    regions.dispose();assert.equal(scene.children.length,0)
  })
  await test('all three region types retain their colors/dashes and follow source style, visibility and disposal',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const create=(className,color,dashArray)=>({options:{className,color,dashArray,weight:3},getLatLngs:()=>[[new LatLng(0,0),new LatLng(0,3),new LatLng(-3,3)]]})
    map.layers=[create('demo-map-activity','#e0453a','6 4'),create('demo-map-capture','#f4cf67','0'),create('demo-map-frontline','#01ff84','10 7')]
    const regions=new ThreeRegionBoundaries(map,scene,(lat,lng)=>new THREE.Vector3(lng,0,-lat),()=> '1')
    regions.update(true);assert.equal(regions.group.children.length,6)
    for(let i=0;i<3;i++){
      const [outline,line]=regions.group.children.slice(i*2,i*2+2)
      assert.equal(line.material.color.getHexString(),map.layers[i].options.color.slice(1))
      assert.equal(line.material.dashed,i!==1);assert.equal(outline.material.dashed,line.material.dashed)
      assert.equal(outline.material.dashSize,line.material.dashSize);assert.equal(outline.material.gapSize,line.material.gapSize)
      assert.deepEqual(Array.from(outline.geometry.getAttribute('instanceDistanceStart').array),Array.from(line.geometry.getAttribute('instanceDistanceStart').array))
    }
    const line=regions.group.children[1],originalGeometry=line.geometry;let released=0
    line.material.addEventListener('dispose',()=>released++)
    map.layers[0].options.weight=4;map.layers[0].options.color='#01ff84';regions.update(true)
    assert.equal(released,1);assert.notEqual(regions.group.getObjectByName('demo-map-activity').geometry,originalGeometry)
    assert.equal(regions.group.getObjectByName('demo-map-activity').material.linewidth,4)
    map.layers[0].options.stroke=false;regions.update(true);assert.equal(regions.group.children.length,4)
    map.layers=[];regions.update(true);assert.equal(regions.group.children.length,0)
    regions.dispose();assert.equal(scene.children.length,0)
  })

  const exploreCamera=new THREE.PerspectiveCamera(43,1.6,1,8000),exploreTarget=new THREE.Vector3(0,0,0),element=new ElementStub(),modes=[]
  exploreCamera.position.set(10,100,100);exploreCamera.lookAt(exploreTarget)
  const original=exploreCamera.position.clone(),ground=(x,z)=>10+x*.02+z*.03
  const explorer=new ExplorerCamera(exploreCamera,element,exploreTarget,ground,()=>{},mode=>modes.push(mode))
  await test('first-person walking uses eye height, continuous WASD movement and threefold Shift speed',()=>{
    explorer.enter();assert.equal(explorer.mode,'walk');assert.equal(exploreCamera.fov,68)
    assert(Math.abs(exploreCamera.position.y-ground(exploreCamera.position.x,exploreCamera.position.z)-1.7)<1e-6)
    let start=exploreCamera.position.clone();key('KeyW');for(let i=0;i<60;i++)explorer.update(1/60);key('KeyW','keyup')
    const normal=Math.hypot(exploreCamera.position.x-start.x,exploreCamera.position.z-start.z);assert(Math.abs(normal-4.5)<.001)
    start=exploreCamera.position.clone();key('ShiftLeft');key('KeyW');for(let i=0;i<60;i++)explorer.update(1/60);key('KeyW','keyup');key('ShiftLeft','keyup')
    assert(Math.abs(Math.hypot(exploreCamera.position.x-start.x,exploreCamera.position.z-start.z)-normal*3)<.001)
    assert(Math.abs(exploreCamera.position.y-ground(exploreCamera.position.x,exploreCamera.position.z)-1.7)<.01)
  })
  await test('double Space toggles flight once, held Space does not retrigger, and cancelling flight settles to ground',()=>{
    key('Space');key('Space','keyup');key('Space');key('Space','keyup');assert.equal(explorer.mode,'fly')
    key('Space','keydown',{repeat:true});assert.equal(explorer.mode,'fly');key('Space','keyup')
    const height=exploreCamera.position.y;key('KeyE');for(let i=0;i<60;i++)explorer.update(1/60);key('KeyE','keyup');assert(exploreCamera.position.y>height+10)
    key('Space');key('Space','keyup');key('Space');key('Space','keyup');assert.equal(explorer.mode,'walk')
    for(let i=0;i<180;i++)explorer.update(1/60)
    assert(Math.abs(exploreCamera.position.y-ground(exploreCamera.position.x,exploreCamera.position.z)-1.7)<.01)
  })
  await test('blur/suspend stops exploration input and returning to tactical view restores the saved camera',()=>{
    key('KeyW');window.dispatchEvent(new Event('blur'));const start=exploreCamera.position.clone();assert.equal(explorer.update(.02),false);assert.deepEqual(exploreCamera.position,start)
    explorer.exit();assert(exploreCamera.position.distanceTo(original)<1e-9);assert.equal(exploreCamera.fov,43);assert.equal(explorer.mode,'orbit')
    explorer.dispose();assert(modes.includes('fly'))
  })
  await test('both Ctrl keys descend only in flight, combine with WASD/Shift, respect the floor and preserve editing shortcuts',()=>{
    const camera=new THREE.PerspectiveCamera(),target=new THREE.Vector3(),element=new ElementStub()
    camera.position.set(0,10,10);camera.lookAt(target)
    const explorer=new ExplorerCamera(camera,element,target,()=>0,()=>{},()=>{})
    explorer.enter()
    assert.equal(key('ControlLeft','keydown',{ctrlKey:true}).defaultPrevented,false)
    assert.equal(key('KeyS','keydown',{ctrlKey:true}).defaultPrevented,false)
    assert.equal(explorer.update(.02),false)
    key('Space');key('Space','keyup');key('Space');key('Space','keyup');assert.equal(explorer.mode,'fly')
    key('KeyE');for(let i=0;i<60;i++)explorer.update(1/60);key('KeyE','keyup')
    for(const control of ['ControlLeft','ControlRight']){
      const start=camera.position.y
      assert(key(control,'keydown',{ctrlKey:true}).defaultPrevented)
      for(let i=0;i<15;i++)explorer.update(1/60)
      key(control,'keyup');assert(Math.abs(start-camera.position.y-3)<1e-6)
    }
    const start=camera.position.clone()
    key('ControlLeft','keydown',{ctrlKey:true});assert(key('KeyW','keydown',{ctrlKey:true}).defaultPrevented)
    for(let i=0;i<30;i++)explorer.update(1/60)
    key('KeyW','keyup');key('ControlLeft','keyup')
    assert(camera.position.y<start.y);assert(camera.position.z<start.z)
    assert(Math.abs(camera.position.distanceTo(start)-6)<1e-6)
    key('KeyE');for(let i=0;i<60;i++)explorer.update(1/60);key('KeyE','keyup')
    const fast=camera.position.y
    key('ControlRight','keydown',{ctrlKey:true});key('ShiftLeft','keydown',{ctrlKey:true})
    for(let i=0;i<12;i++)explorer.update(1/60)
    key('ShiftLeft','keyup');key('ControlRight','keyup');assert(Math.abs(fast-camera.position.y-7.2)<1e-6)
    assert.equal(key('KeyC','keydown',{ctrlKey:true}).defaultPrevented,false)
    const editing=new ElementStub();editing.closest=()=>editing
    const event=new Event('keydown',{cancelable:true});Object.assign(event,{code:'ControlLeft',ctrlKey:true})
    Object.defineProperty(event,'target',{value:editing});window.dispatchEvent(event)
    assert.equal(event.defaultPrevented,false);assert.equal(explorer.update(.02),false)
    key('ControlLeft','keydown',{ctrlKey:true});for(let i=0;i<120;i++)explorer.update(1/60)
    assert(Math.abs(camera.position.y-1.7)<1e-6)
    explorer.dispose()
    assert.equal(key('ControlLeft','keydown',{ctrlKey:true}).defaultPrevented,false)
  })
  await test('mouse lock transitions and abnormal deltas cannot spin the camera; ordinary fast look stays continuous across north',()=>{
    const camera=new THREE.PerspectiveCamera(),target=new THREE.Vector3(),element=new ElementStub()
    camera.position.set(0,10,10);camera.lookAt(target)
    const explorer=new ExplorerCamera(camera,element,target,()=>0,()=>{},()=>{}),move=(extra)=>{
      const event=new Event('mousemove');Object.assign(event,{movementX:0,movementY:0,clientX:0,clientY:0,...extra});document.dispatchEvent(event)
    },down=(x,y)=>{const event=new Event('pointerdown',{cancelable:true});Object.assign(event,{button:2,clientX:x,clientY:y});element.dispatchEvent(event)}
    explorer.enter();let before=camera.quaternion.clone()
    document.pointerLockElement=element;document.dispatchEvent(new Event('pointerlockchange'))
    move({movementX:3000});assert(camera.quaternion.angleTo(before)<1e-7)
    move({movementX:20});assert(Math.abs(camera.quaternion.angleTo(before)-.05)<1e-6)
    before=camera.quaternion.clone()
    move({movementX:5000,movementY:2000});move({movementX:NaN});assert(camera.quaternion.angleTo(before)<1e-7)
    move({movementX:8});assert(Math.abs(camera.quaternion.angleTo(before)-.02)<1e-6)
    explorer.setBearing(179);before=camera.quaternion.clone();move({movementX:-20})
    assert(Math.abs(camera.quaternion.angleTo(before)-.05)<1e-6)
    key('KeyW');document.pointerLockElement=null;document.dispatchEvent(new Event('pointerlockchange'))
    assert.equal(explorer.update(.02),false);before=camera.quaternion.clone()
    move({clientX:2000,clientY:2000});assert(camera.quaternion.angleTo(before)<1e-7)
    down(100,100);move({clientX:110,clientY:100});assert(Math.abs(camera.quaternion.angleTo(before)-.025)<1e-6)
    before=camera.quaternion.clone();move({clientX:5000,clientY:100});assert(camera.quaternion.angleTo(before)<1e-7)
    move({clientX:5004,clientY:100});assert(Math.abs(camera.quaternion.angleTo(before)-.01)<1e-6)
    before=camera.quaternion.clone();window.dispatchEvent(new Event('blur'));move({clientX:9000});assert(camera.quaternion.angleTo(before)<1e-7)
    down(100,100);window.dispatchEvent(new Event('pointercancel'));move({clientX:200,clientY:100});assert(camera.quaternion.angleTo(before)<1e-7)
    document.pointerLockElement=element;document.dispatchEvent(new Event('pointerlockchange'));move({movementX:10})
    before=camera.quaternion.clone();document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));move({movementX:100})
    document.hidden=false;move({movementX:100});assert(camera.quaternion.angleTo(before)<1e-7)
    move({movementX:8});assert(Math.abs(camera.quaternion.angleTo(before)-.02)<1e-6)
    explorer.dispose();document.pointerLockElement=null;document.dispatchEvent(new Event('pointerlockchange'))
  })

  const folder=path.join(ROOT,'public/scene/vehicles'),manifest=JSON.parse(await fs.readFile(path.join(folder,'manifest.json'),'utf8'))
  await test('all 16 source model payloads pass checksums, finite geometry/index checks and the bounded vehicle budget',async()=>{
    let bytes=(await fs.stat(path.join(folder,'manifest.json'))).size
    for(const record of Object.values(manifest.vehicles)){
      const file=await fs.readFile(path.join(folder,record.url)),envelope=JSON.parse(file);bytes+=file.length
      const buffer=zlib.gunzipSync(Buffer.from(envelope.data,'base64'));assert.equal(buffer.length,envelope.rawBytes)
      assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'),envelope.sha256)
      assert(record.maxPositionErrorMeters<.005)
      for(let i=0;i<record.indexCount;i++)assert((record.indexType==='uint16'?buffer.readUInt16LE(record.indexOffset+i*2):buffer.readUInt32LE(record.indexOffset+i*4))<record.vertexCount)
      for(let i=0;i<record.vertexCount*3;i++)assert(Number.isFinite(buffer.readUInt16LE(record.positionOffset+i*2)*record.scale[i%3]+record.min[i%3]))
    }
    assert.equal(Object.keys(manifest.vehicles).length,16);assert(bytes<3*1024*1024)
    for(const template of CUSTOM_VEHICLES)assert(manifest.vehicles[ThreeGroundLayer.modelKey(template)],template.name)
  })
  const fetches=[]
  globalThis.fetch=async url=>{fetches.push(String(url));return new Response(await fs.readFile(path.join(folder,String(url).replace('/scene/vehicles/',''))))}
  const scene=new THREE.Scene(),toWorld=(lat,lng,lift=0)=>new THREE.Vector3((lng-128)*4.6875,20+lift,(-lat-128)*4.6875)
  const layer=new ThreeGroundLayer({scene,toWorld,sampleHeight:()=>20,invalidate(){}})
  const vehicle={uid:'manual',name:'M1A4主战坦克',category:'tank',side:'attack',lat:-128,lng:128,rotation:0}
  const props={view:'attack',state:{vehicles:{attack:[vehicle,{...vehicle,uid:'refresh',sourceType:'vehicle-refresh',lat:-125}],defense:[]}},wargame:{enabled:true},operators:[{uid:'op',side:'attack',team:'A',lat:-130,lng:130}],teams:[],buildings:[],fieldSupports:[],layers:{vehicleRefresh:true},modeStageId:'S1',capturedStageIndex:0,stages:[],modeData:{stages:[{id:'S1',points:[{name:'A'}]},{id:'S2',points:[{name:'B'}]}],vehicleRefreshPoints:[{uid:'r',lat:-122,lng:131}],vehicleRefreshRules:[{uid:'rule',refreshPointUid:'r',objective:'A'}]}}
  await test('manual and refreshed vehicle deployments share one lazy model load and both generate grounded source meshes and rings',async()=>{
    assert.equal(fetches.length,0);layer.update(props);await Promise.all(layer.pending.values());await Promise.resolve();await Promise.resolve()
    assert.equal(fetches.filter(url=>url.endsWith('/mbt.json')).length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:manual').children.length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:refresh').children.length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:manual').children[0].geometry,layer.group.getObjectByName('deployed-vehicle:refresh').children[0].geometry)
    const ring=layer.group.getObjectByName('ground-ring:refresh:r');assert(ring)
    assert(Math.abs(ring.geometry.getAttribute('position').getY(0)-20.28)<.001)
    layer.update(props);assert.equal(fetches.length,2)
    const before=JSON.stringify(props),preview=new Event('mobile-route-anchor-drag')
    preview.detail={kind:'vehicle',uid:'manual',lat:-118,lng:140};window.dispatchEvent(preview)
    assert(layer.group.getObjectByName('deployed-vehicle:manual').position.distanceTo(toWorld(-118,140,.12))<.001)
    assert.equal(JSON.stringify(props),before)
  })
  await test('vehicle move/rotation and stage/layer changes update the model/rings without changing shared tactical data',()=>{
    const source=JSON.stringify(props)
    const moved=structuredClone(props);moved.state.vehicles.attack[0].lat=-100;moved.state.vehicles.attack[0].rotation=90;moved.modeStageId='S2'
    layer.update(moved)
    const mesh=layer.group.getObjectByName('deployed-vehicle:manual');assert(mesh.position.distanceTo(toWorld(-100,128,.12))<.001);assert(Math.abs(mesh.rotation.y)<1e-9)
    assert.equal(layer.group.getObjectByName('ground-ring:refresh:r'),undefined)
    assert.equal(JSON.stringify(props),source)
    layer.dispose();assert.equal(scene.children.length,0)
  })
  await test('disposing during a pending vehicle fetch cannot attach stale models after the view is gone',async()=>{
    let release,started
    const fetching=new Promise(resolve=>{started=resolve})
    const currentFetch=globalThis.fetch
    globalThis.fetch=async url=>{
      if(!String(url).endsWith('/manifest.json'))await new Promise(resolve=>{release=resolve;started()})
      return currentFetch(url)
    }
    const tempScene=new THREE.Scene(),temp=new ThreeGroundLayer({scene:tempScene,toWorld,sampleHeight:()=>20,invalidate(){}})
    temp.update(props)
    await fetching
    assert(release)
    const waiting=[...temp.pending.values()]
    temp.dispose();release();await Promise.all(waiting);await Promise.resolve()
    assert.equal(tempScene.children.length,0);assert.equal(temp.group.children.length,0)
    globalThis.fetch=currentFetch
  })
  await test('demand scheduling coalesces camera/UI changes and returns fully idle',()=>{
    const queued=new Map();let id=0,draws=0
    const scheduler=new RenderScheduler(()=>{draws++;return false},()=>true,callback=>{queued.set(++id,callback);return id},key=>queued.delete(key))
    scheduler.invalidate();scheduler.invalidate();assert.equal(queued.size,1)
    const callback=queued.values().next().value;queued.clear();callback(0);assert.equal(draws,1);assert.equal(queued.size,0);scheduler.dispose()
  })
  console.log(`\n${checks} shared 2D/3D UI, vehicle and exploration checks passed.`)
}
main().catch(error=>{console.error(error);process.exitCode=1})
