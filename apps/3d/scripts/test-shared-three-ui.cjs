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
  options={zoomSnap:1}
  _rotate=true;_loaded=true;center=new LatLng(-128,128); zoom=3; bearing=0; events=[];layers=[];listeners=new Map();container=new ElementStub();pane=new ElementStub()
  dragging=handler();scrollWheelZoom=handler();doubleClickZoom=handler();touchZoom=handler();boxZoom=handler();keyboard=handler(false)
  size=new Point(1000,625);clientSize=this.size;_sizeChanged=false;nativeResizeCalls=0
  getSize(){if(this._sizeChanged){this.size=this.clientSize;this._sizeChanged=false}return this.size.clone()}
  invalidateSize(){this.nativeResizeCalls++;this.pane.style.transform='translate3d(100px,20px,0px)';return this}
  getCenter(){return this.center}
  getZoom(){return this.zoom}
  getBearing(){return this.bearing}
  setBearing(value){this.bearing=value;return this}
  setView(center,zoom){
    this.center=Array.isArray(center)?new LatLng(...center):center
    const snap=this.options.zoomSnap
    if(zoom!=null)this.zoom=snap?Math.round(zoom/snap)*snap:zoom
    return this
  }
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
  listens(name){return Boolean(this.listeners.get(name)?.size)}
}
function key(code,type='keydown',extra={}){
  const event=new Event(type,{cancelable:true});Object.assign(event,{code,key:code==='Space'?' ':code.replace(/^Key/,''),repeat:false,ctrlKey:false,metaKey:false,altKey:false,...extra});window.dispatchEvent(event);return event
}

async function main(){
  const {build}=await import('rolldown'),THREE=await import('three')
  const output=path.join(ROOT,'tmp/tests-shared-three-ui/runtime.mjs');await fs.mkdir(path.dirname(output),{recursive:true})
  await build({input:'shared-three-tests',external:id=>id==='three'||id.startsWith('three/'),plugins:[{
    name:'entry',resolveId:id=>id==='shared-three-tests'?'\0shared-three-tests':
      id==='@deltaforce/ui/tactical-map-options'?path.resolve(ROOT,'../../packages/ui/src/tactical-map-options.ts'):null,
    load:id=>id==='\0shared-three-tests'?['LeafletThreeProjection','ExplorerCamera','ExplorerMinimap','ThreeGroundLayer','ThreeRegionBoundaries','GroundOverlayPaths','RenderScheduler'].map(name=>`export {${name}} from ${JSON.stringify(path.join(ROOT,'src/three',name+'.ts').replaceAll('\\','/'))}`).join('\n')+`\nexport {CUSTOM_VEHICLES} from ${JSON.stringify(path.join(ROOT,'src/config/customVehicles.ts').replaceAll('\\','/'))}`:null,
  }],output:{file:output,format:'esm'},logLevel:'silent'})
  const {LeafletThreeProjection,ExplorerCamera,ExplorerMinimap,ThreeGroundLayer,ThreeRegionBoundaries,GroundOverlayPaths,RenderScheduler,CUSTOM_VEHICLES}=await import(pathToFileURL(output).href)
  let checks=0
  const test=async(name,run)=>{await run();checks++;console.log('PASS',name)}
  const terrain={exaggeration:1,displayRevision:0,metersPerMapUnit:4.6875,toWorld:(lat,lng)=>new THREE.Vector3((lng-128)*4.6875,0,(-lat-128)*4.6875),toLatLng:p=>[-p.z/4.6875-128,p.x/4.6875+128],raycastSurface:ray=>ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3())}
  const camera=new THREE.PerspectiveCamera(43,1.6,1,8000),target=new THREE.Vector3()
  camera.position.set(300,500,600);camera.lookAt(target);camera.updateMatrixWorld()
  await test('walking labels and tooltips share line of sight, respect tunnel holes and reset when returning to tactics',()=>{
    const map=new MapStub(), cam=new THREE.PerspectiveCamera(60,1.6,.08,800)
    cam.position.set(0,1.7,16);cam.lookAt(target)
    let wall=true,ridge=false,opening=false,checks=0
    const surface={...terrain,sampleDisplayHeight:(x,z)=>ridge && z>=7 && z<=9 ? 4 : 0,
      isTerrainOpening:()=>opening,collision:{occludes(){checks++;return wall}}}
    const icon=new ElementStub(),popup=new ElementStub(),shadow=new ElementStub()
    const marker={options:{},getLatLng:()=>new LatLng(-128,128),getElement:()=>icon,update(){},_shadow:shadow}
    const tooltip={...marker,_source:marker,getElement:()=>popup,_shadow:null}
    map.layers=[marker,tooltip]
    const projection=new LeafletThreeProjection(map,{camera:cam,terrain:surface,target,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}})
    const hidden=expected=>[icon,popup,shadow].forEach(el=>assert.equal(el.classList.contains('three-occluded'),expected))
    projection.update(undefined,true);hidden(true);assert.equal(checks,1)
    cam.rotateY(.03);projection.update(undefined,true);hidden(true);assert.equal(checks,1)
    wall=false;surface.displayRevision++;projection.update(undefined,true);hidden(false)
    ridge=true;surface.displayRevision++;projection.update(undefined,true);hidden(true)
    opening=true;surface.displayRevision++;projection.update(undefined,true);hidden(false)
    cam.position.z=720;projection.update(undefined,true);hidden(true)
    projection.update(undefined,false);hidden(false)
    projection.update(undefined,true);hidden(true)
    projection.dispose();hidden(false)
  })
  await test('first person replaces route SVGs with open depth-tested strokes and releases the class on exit',()=>{
    const map=new MapStub(),scene=new THREE.Scene(),el=new ElementStub()
    const route=[new LatLng(-128,128),new LatLng(-127,129),new LatLng(-126,129)]
    const layer={getLatLngs:()=>route,getElement:()=>el,options:{className:'route',color:'#00ff00'}}
    map.layers=[layer]
    const regions=new ThreeRegionBoundaries(map,scene,new GroundOverlayPaths(terrain))
    regions.update(true)
    const line=regions.group.getObjectByName('route')
    assert(el.classList.contains('three-depth-stroke'));assert(line.material.depthTest)
    const end=line.geometry.getAttribute('instanceEnd')
    assert.equal(end.getX(end.count-1),terrain.toWorld(-126,129).x)
    assert.equal(end.getZ(end.count-1),terrain.toWorld(-126,129).z)
    regions.dispose();assert(!el.classList.contains('three-depth-stroke'))
  })
  await test('mouse and touch toggle only the inset; hidden maps stop drawing and stay folded through a 2D round trip',()=>{
    let control, frames=0, invalidations=0
    const tiles=[], props={layers:{points:false},stages:[],capturedStageIndex:0}
    const config={name:'堑壕战',tileUrl:'/maps/{z}/{x}/{y}',minZoom:0,maxZoom:6,maxNativeZoom:4}
    const host={querySelector:()=>({prepend:node=>{control=node}})}
    const ctx=new Proxy({setTransform(){frames++}},{get:(obj,key)=>obj[key]??(()=>{})})
    class NodeStub extends ElementStub {
      append(...children){this.children=children}
      setAttribute(name,value){this[name]=value}
      getContext(){return ctx}
      blur(){}
      remove(){if(this===control)control=undefined}
    }
    document.createElement=()=>new NodeStub()
    globalThis.Image=class { constructor(){tiles.push(this)} }
    const mount=()=>new ExplorerMinimap(host,terrain,config,()=>{invalidations++})
    const send=(button,type,extra={})=>{
      const event=Object.assign(new Event(type,{bubbles:true,cancelable:true}),extra)
      button.dispatchEvent(event)
      assert(event.cancelBubble && !event.defaultPrevented,type)
    }
    try {
      let inset=mount()
      const [canvas,button]=control.children
      assert.equal(button['aria-label'],'收起小地图')
      inset.draw(camera,props,target)
      assert.equal(frames,1);assert(tiles.length>0)
      const initialCount=tiles.length
      send(button,'mousedown');send(button,'click',{detail:1})
      assert(canvas.hidden && control.classList.contains('collapsed'))
      assert.equal(button['aria-expanded'],'false')
      assert(tiles.every(image=>image.onload===null))
      inset.draw(camera,props)
      assert.equal(frames,1);assert.equal(tiles.length,initialCount)
      send(button,'pointerdown',{pointerType:'touch'});send(button,'touchstart');send(button,'click')
      assert.equal(invalidations,1);assert.equal(canvas.hidden,false)
      inset.draw(camera,props,target)
      assert.equal(frames,2)
      send(button,'keydown',{key:' '});send(button,'click')
      inset.dispose();assert.equal(control,undefined)
      button.dispatchEvent(new Event('click'))
      inset=mount()
      const [remounted,restore]=control.children
      assert(remounted.hidden);assert.equal(restore['aria-label'],'展开小地图')
      send(restore,'click')
      assert.equal(restore['aria-expanded'],'true')
      inset.draw(camera,props)
      assert.equal(frames,3)
      inset.dispose()
    } finally {delete document.createElement;delete globalThis.Image}
  })

  const map=new MapStub(), nativeProject=map.latLngToLayerPoint, nativeZoom=map.getZoom, nativeBearing=map.setBearing
  let iconUpdates=0, focusCalls=0, zoomFactor=0, bearingSet=0
  const icon={immutable:'original-2d-icon'}, marker={options:{},update(){iconUpdates++},icon}
  const polygon={options:{fill:true},_projectLatlngs(){},_reset(){},_path:{}}
  map.layers.push(marker,polygon)
  const adapter=new LeafletThreeProjection(map,{camera,terrain,target,
    focus(lat,lng,distance){focusCalls++;const next=terrain.toWorld(lat,lng),offset=camera.position.clone().sub(target);if(distance!=null)offset.setLength(distance);target.copy(next);camera.position.copy(target).add(offset);camera.lookAt(target)},
    bearing:()=>34,setBearing:value=>{bearingSet=value},zoom:factor=>{zoomFactor=factor},invalidate(){},invalidateViewport(){}})
  adapter.update()

  await test('original Leaflet icon/menu objects are retained while ground projection round-trips through the actual camera',()=>{
    for(const ll of [[-128,128],[-118,138],[-140,110]]){
      const pixel=map.latLngToContainerPoint(ll),back=map.containerPointToLatLng(pixel)
      assert(Math.abs(back.lat-ll[0])<1e-6&&Math.abs(back.lng-ll[1])<1e-6)
    }
    assert.equal(marker.icon,icon);assert(iconUpdates>0);assert.equal(map._rotate,false)
    assert.equal(map.dragging.enabled(),false);assert.equal(map.getBearing(),34)
    map.dragging.enable();assert.equal(map.dragging.enabled(),false)
  })
  await test('shared 2D zoom, compass and locate commands operate the 3D camera adapter',()=>{
    map.zoomIn();assert.equal(zoomFactor,.5);map.zoomOut();assert.equal(zoomFactor,2)
    map.setBearing(75);assert.equal(bearingSet,75)
    map.flyTo([-120,135],4.4);assert.equal(focusCalls,1);assert(camera.position.distanceTo(target)>50)
    camera.updateMatrixWorld();adapter.update()
    const calls=map.events.filter(([type])=>type==='rotate').length
    adapter.update();adapter.update();assert.equal(map.events.filter(([type])=>type==='rotate').length,calls)
  })
  await test('panTo options cannot become a zoom level or corrupt the oblique camera',()=>{
    const before=camera.position.clone().sub(target)
    map.panTo([-119,140],{paddingTopLeft:new Point(15,15),paddingBottomRight:new Point(15,15)})
    adapter.update()
    assert(target.distanceTo(terrain.toWorld(-119,140))<1e-7)
    assert(camera.position.clone().sub(target).distanceTo(before)<1e-7)
    assert(Number.isFinite(map.getZoom()))
    const calls=focusCalls
    map.setView([-121,145],NaN)
    map.panTo([NaN,140])
    assert.equal(focusCalls,calls,'invalid focus coordinates or camera distance must not reach the orbit controls')
  })
  await test('boundaries are terrain-densified and clipped at the camera near plane; only the original point icons own interactions',()=>{
    camera.position.set(0,1.7,0);camera.lookAt(0,1.7,-100);adapter.update()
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

  await test('3D +/- use camera limits on first mobile entry, after pinching and after a 2D round trip',async()=>{
    // Leaflet 1.9 reads _zoom directly, not the projected getZoom().
    document.documentElement=new ElementStub();document.createElement=()=>new ElementStub()
    window.devicePixelRatio=2
    const {Control}=require('leaflet')
    delete document.documentElement;delete document.createElement;delete window.devicePixelRatio
    const {OrbitControls}=await import('three/addons/controls/OrbitControls.js')
    const {alignOrbitToFlatView,readFlatView}=await import('../src/three/TacticalViewport.ts')
    const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,2,1,8000),controls=new OrbitControls(cam)
    const control=map.zoomControl=new Control.Zoom()
    const button=()=>Object.assign(new ElementStub(),{setAttribute(k,v){this[k]=v},blur(){}})
    const plus=control._zoomInButton=button(),minus=control._zoomOutButton=button()
    control._map=map
    control.getContainer=()=>({querySelector:selector=>selector==='.leaflet-control-zoom-in'?plus:minus})
    map.getMinZoom=()=>1.5;map.getMaxZoom=()=>6
    map.options.zoomDelta=.5;map.size=new Point(800,400)
    const refresh=()=>control._updateDisabled()
    map.on('zoomend',refresh)
    const tap=(link,shiftKey=false)=>{
      const event=Object.assign(new Event('click',{bubbles:true,cancelable:true}),{shiftKey,detail:1})
      if(link.dispatchEvent(event)) (link===minus?control._zoomOut:control._zoomIn).call(control,event)
    }
    for(const level of [map.getMinZoom(),map.getMaxZoom()]){
      map._zoom=map.zoom=level;refresh()
      const first=level===map.getMinZoom()?minus:plus
      assert.equal(first['aria-disabled'],'true')
      controls.minDistance=15;controls.maxDistance=2600
      alignOrbitToFlatView(readFlatView(map),cam,controls,terrain,400)
      const start=controls.getDistance()
      const adapter=new LeafletThreeProjection(map,{camera:cam,terrain,target:controls.target,zoomLimits:controls,
        focus(){},bearing:()=>0,setBearing(){},invalidate(){},invalidateViewport(){},
        zoom:factor=>{cam.position.sub(controls.target).multiplyScalar(factor).add(controls.target);controls.update()}})
      const expected=level===map.getMinZoom()?Math.SQRT2:Math.SQRT1_2
      tap(first)
      assert(Math.abs(controls.getDistance()-start*expected)<1e-6,'first click must move the camera by one mobile step')
      assert.equal(map._zoom,level)
      adapter.update();map.fire('zoomend')
      assert.equal(first['aria-disabled'],'false')
      cam.position.sub(controls.target).setLength(controls.maxDistance).add(controls.target)
      controls.update();adapter.update()
      assert(minus.classList.contains('leaflet-disabled'))
      tap(plus,true);adapter.update()
      assert(Math.abs(controls.getDistance()-controls.maxDistance*2**-1.5)<1e-6)
      assert.equal(minus['aria-disabled'],'false')
      adapter.dispose()
      assert.equal(first['aria-disabled'],'true')
      map.zoom=level;tap(first);assert.equal(map.zoom,level)
      const other=first===plus?minus:plus
      tap(other);assert.notEqual(map.zoom,level)
    }
  })

  await test('each flat view enters orbit at its current ground position, CSS pixel scale and heading',async()=>{
    const {readFlatView,alignOrbitToFlatView}=await import('../src/three/TacticalViewport.ts')
    const {OrbitControls}=await import('three/addons/controls/OrbitControls.js')
    const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,1.6,1,20000),controls=new OrbitControls(cam)
    for(const [lat,lng,zoom,bearing,scale,height] of [[-117,112,4,0,4.6875,800],[-145,136,5.37,312,6.25,910],[-128,128,.5,90,4.6875,1440],[-116,118,8,0,4.6875,600]]){
      controls.minDistance=15;controls.maxDistance=2600
      map.center=new LatLng(lat,lng);map.bearing=bearing;map.zoom=zoom
      const surface={metersPerMapUnit:scale,toWorld:(a,b)=>new THREE.Vector3((b-128)*scale,67,(-a-128)*scale)}
      const view=readFlatView(map)
      map.center=new LatLng(-128,128) // loading/resize cannot replace the snapshot
      alignOrbitToFlatView(view,cam,controls,surface,height)
      cam.updateMatrixWorld()
      const center=surface.toWorld(lat,lng),east=surface.toWorld(lat,lng+1).project(cam)
      assert(controls.target.distanceTo(center)<1e-8)
      center.project(cam)
      assert(Math.hypot(center.x,center.y)<1e-8)
      const radians=bearing*Math.PI/180
      assert(Math.abs(east.x*cam.aspect*height/2-Math.cos(radians)*2**zoom)<1e-5)
      assert(Math.abs(-east.y*height/2-Math.sin(radians)*2**zoom)<1e-5)
    }
  })

  await test('returning to 2D uses the visible slope center and unsnapped scale, falling back to the orbit target on a miss',()=>{
    for(const hit of [true,false]){
      const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,1.6,1,8000)
      const target=terrain.toWorld(-122,114),surface=hit?terrain:{...terrain,raycastSurface:()=>null}
      cam.position.copy(target).add(new THREE.Vector3(0,120,160));cam.lookAt(target)
      const projection=new LeafletThreeProjection(map,{camera:cam,terrain:surface,target,focus(){},bearing:()=>45,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}})
      projection.update({width:1280,height:800,left:0,top:0,offsetX:12,offsetY:7})
      const pan=new THREE.Vector3(20,30,-15)
      target.add(pan);cam.position.add(pan)
      projection.dispose()
      const focus=target.clone()
      if(hit)focus.add(new THREE.Vector3(0,-30,-40))
      const [lat,lng]=terrain.toLatLng(focus)
      assert(Math.hypot(map.center.lat-lat,map.center.lng-lng)<1e-7)
      const distance=hit?250:200
      assert(Math.abs(2**map.zoom-400*terrain.metersPerMapUnit/(distance*Math.tan(cam.fov*Math.PI/360)))<1e-7)
      assert.equal(map.options.zoomSnap,1);assert.equal(map.bearing,45)
    }
  })

  await test('resize commits the canvas CSS viewport without Leaflet auto-pan and terrain-only changes reproject in the same frame',()=>{
    const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,1.6,.08,8000),at=new THREE.Vector3()
    let height=0, drawn, resizeRequests=0
    const surface={...terrain,toWorld:(lat,lng)=>new THREE.Vector3((lng-128)*4.6875,height,(-lat-128)*4.6875),
      raycastSurface:ray=>ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),-height),new THREE.Vector3())}
    cam.position.set(0,18,24);cam.lookAt(at)
    const marker={options:{},update(){drawn=map.latLngToLayerPoint([-128,128])}}
    map.layers=[marker]
    const resizeNative=map.invalidateSize
    const projection=new LeafletThreeProjection(map,{camera:cam,terrain:surface,target:at,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){resizeRequests++}})
    projection.update()
    map.clientSize=new Point(1200,700)
    map.invalidateSize({animate:false,pan:true});assert.equal(resizeRequests,1);assert.equal(map.getSize().x,1000)
    cam.aspect=1180/690;cam.updateProjectionMatrix()
    const viewport={width:1180,height:690,left:40,top:20,offsetX:12,offsetY:7}
    projection.update(viewport)
    assert(Math.abs(drawn.x-602)<1e-7&&Math.abs(drawn.y-352)<1e-7);assert.equal(map.getSize().x,1200)
    assert.equal(map.nativeResizeCalls,0);assert.equal(map.pane.style.transform,'translate3d(0px,0px,0px)')
    assert.equal(map.events.filter(([name])=>name==='resize').length,1)
    const before=drawn.y
    height=.4;surface.displayRevision++;projection.update(viewport)
    assert(before-drawn.y>1)
    const groundPixel=surface.toWorld(-128,128).project(cam)
    assert(Math.abs(drawn.y-(7+(1-groundPixel.y)*690/2))<1e-7)
    const hit=projection.pick(drawn);assert(Math.abs(hit.lat+128)<1e-7&&Math.abs(hit.lng-128)<1e-7)
    cam.zoom=1.25;cam.updateProjectionMatrix();projection.update(viewport)
    assert(drawn.y<7+(1-groundPixel.y)*690/2)
    projection.dispose();assert.equal(map.invalidateSize,resizeNative)
  })

  await test('orbit zoom redraws immediately, but emits only one completion event after the camera settles',async()=>{
    const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,1.6,1,8000),at=new THREE.Vector3()
    cam.position.set(0,180,240);cam.lookAt(at)
    const projection=new LeafletThreeProjection(map,{camera:cam,terrain,target:at,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}})
    const count=name=>map.events.filter(([type])=>type===name).length
    projection.beginGesture()
    for(let i=0;i<12;i++){cam.position.multiplyScalar(.97);cam.lookAt(at);projection.update()}
    assert.equal(count('move'),12);assert.equal(count('zoomend'),0);assert.equal(count('rotate'),0)
    projection.endGesture()
    await new Promise(resolve=>setTimeout(resolve,160))
    projection.update();projection.update()
    assert.equal(count('zoomend'),1);assert.equal(count('moveend'),1)
    projection.dispose()
  })

  await test('sky clicks do not create or move a tactical point, while a valid drag can release off terrain',()=>{
    const map=new MapStub(),cam=new THREE.PerspectiveCamera(43,1.6,.08,8000),at=new THREE.Vector3()
    cam.position.set(0,20,30);cam.lookAt(at)
    let raycasts=0
    const surface={...terrain,raycastSurface(ray){raycasts++;return Math.abs(ray.direction.x)<.1?terrain.raycastSurface(ray):null}}
    const listeners=new Map(), driver={on:(name,cb)=>listeners.set(name,cb),off:name=>listeners.delete(name),_newPos:new Point(980,20)}
    const marker={options:{},update(){},on(){},off(){},dragging:{_draggable:driver},getLatLng:()=>new LatLng(-128,128)}
    map.layers=[marker]
    const projection=new LeafletThreeProjection(map,{camera:cam,terrain:surface,target:at,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}})
    projection.update({width:1000,height:625,left:40,top:20,offsetX:0,offsetY:0})
    const ground={clientX:540,clientY:332.5},sky={clientX:1020,clientY:40},original=raycasts
    assert.equal(projection.forward('mousemove',sky),false);assert.equal(raycasts,original)
    assert.equal(projection.forward('click',sky),false)
    assert.equal(projection.forward('mousedown',ground),true)
    assert.equal(projection.forward('mouseup',sky),true)
    assert.deepEqual(map.events.find(([name])=>name==='mouseup')[1].containerPoint,new Point(500,312.5))
    assert(!map.events.some(([name])=>name==='click'))
    listeners.get('predrag')();assert(Math.abs(driver._newPos.x-500)<1e-7&&Math.abs(driver._newPos.y-312.5)<1e-7)
    map.fire('layerremove',{layer:marker});assert.equal(listeners.size,0)
    projection.dispose()
  })

  await test('cached world paths only resample vertices on terrain tiles whose LOD changes',()=>{
    const samples=[0,0],tileStep=[4,4]
    const surface={exaggeration:1,displayRevision:0,metersPerMapUnit:1,displayHeightVersionAt:x=>tileStep[Number(x>=0)],
      toWorld:(lat,lng)=>{const tile=Number(lng>=0);samples[tile]++;return new THREE.Vector3(lng,tileStep[tile],-lat)}}
    const paths=new GroundOverlayPaths(surface),ring=[new LatLng(0,-10),new LatLng(0,10),new LatLng(8,0)]
    const path=paths.sample(ring,true,1),baseline=[...samples]
    for(let i=0;i<120;i++)assert.equal(paths.sample(ring,true,1),path)
    assert.deepEqual(samples,baseline)
    tileStep[1]=1;surface.displayRevision++
    assert.equal(paths.sample(ring,true,1),path);assert.equal(path.revision,1)
    assert.equal(samples[0],baseline[0]);assert.equal(samples[1],2*baseline[1])
    ring[1].lng=5;assert.notEqual(paths.sample(ring,true,1),path)
  })

  await test('spatial measurement uses an endpoint chord over hills, selected heights and display exaggeration; ordinary paths still drape',()=>{
    const map=new MapStub(),camera=new THREE.PerspectiveCamera(43,1.6,1,8000),target=new THREE.Vector3()
    camera.position.set(200,300,400);camera.lookAt(target);camera.updateMatrixWorld()
    const terrain={exaggeration:1,displayRevision:0,metersPerMapUnit:1,toWorld:(lat,lng)=>new THREE.Vector3(lng,Math.abs(lng)<10?150:0,-lat),
      toLatLng:p=>[-p.z,p.x],raycastSurface:()=>null}
    const line={options:{className:'map-measure-line',fill:false,measureHeights:[10,22]},_projectLatlngs(){},_path:{}},ordinary={options:{fill:false},_projectLatlngs(){},_path:{}}
    map.layers=[line,ordinary]
    const projection=new LeafletThreeProjection(map,{camera,terrain,target,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}})
    const points=[new LatLng(0,-50),new LatLng(0,50)],bounds={extend(){}}
    let result=[];line._projectLatlngs(points,result,bounds)
    assert.equal(result.length,1);assert.equal(result[0].length,2)
    const expected=new THREE.Vector3(-50,10,0).project(camera)
    assert(Math.abs(result[0][0].x-(expected.x+1)*500)<1e-6)
    assert(Math.abs(result[0][0].y-(1-expected.y)*625/2)<1e-6)
    result=[];ordinary._projectLatlngs(points,result,bounds);assert(result[0].length>2)
    terrain.exaggeration=2;result=[];line._projectLatlngs(points,result,bounds)
    const exaggerated=new THREE.Vector3(-50,20,0).project(camera)
    assert.equal(result[0].length,2);assert(Math.abs(result[0][0].y-(1-exaggerated.y)*625/2)<1e-6)
    projection.dispose()
  })
  await test('zipline markers and single open strokes share absolute elevations and depth, even over high terrain',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const camera=new THREE.PerspectiveCamera(43,1.6,1,8000),target=new THREE.Vector3()
    camera.position.set(200,300,400);camera.lookAt(target);camera.updateMatrixWorld()
    const surface={...terrain,metersPerMapUnit:1,exaggeration:1.5,
      toWorld:(lat,lng)=>new THREE.Vector3(lng,lat===0?90:10,-lat)}
    const anchors=[{lat:0,lng:0,alt:0},{lat:0,lng:0,alt:-32}]
    const line={options:{className:'map-zipline-connection',dashArray:'4 4'},getLatLngs:()=>anchors,_projectLatlngs(){},_path:{}}
    map.layers=[line]
    const paths=new GroundOverlayPaths(surface)
    const projection=new LeafletThreeProjection(map,{camera,terrain:surface,target,focus(){},bearing:()=>0,setBearing(){},zoom(){},invalidate(){},invalidateViewport(){}},paths)
    const result=[]
    line._projectLatlngs(anchors,result,{extend(){}})
    assert.equal(result[0].length,2)
    assert.deepEqual(result[0],anchors.map(p=>map.latLngToContainerPoint(p)))
    assert.deepEqual(result[0][1],map.latLngToContainerPoint([0,0,-32]))
    assert.notEqual(result[0][0].y,result[0][1].y)
    const midpoint={lat:0,lng:0,ziplineAnchors:[{lat:-5,lng:0},{lat:5,lng:0,alt:-20}]}
    assert.deepEqual(map.latLngToContainerPoint(midpoint),map.latLngToContainerPoint([0,0,-10/1.5]))
    const regions=new ThreeRegionBoundaries(map,scene,paths)
    regions.update(true)
    const stroke=regions.group.getObjectByName('map-zipline-connection')
    assert(stroke.material.depthTest && stroke.material.dashed)
    assert.equal(stroke.geometry.getAttribute('instanceStart').count,1)
    assert.equal(stroke.geometry.getAttribute('instanceStart').getY(0),0)
    assert.equal(stroke.geometry.getAttribute('instanceEnd').getY(0),-48)
    const start=paths.zipline(anchors)
    surface.displayRevision++
    assert.equal(paths.zipline(anchors),start)
    anchors[1].alt=18
    regions.update(true)
    assert.equal(regions.group.getObjectByName('map-zipline-connection').geometry.getAttribute('instanceEnd').getY(0),27)
    regions.dispose();projection.dispose()
  })
  await test('zero-width defence triangles remain filled but transparent hit areas are not rendered',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const ring=[[new LatLng(-128,128),new LatLng(-127,129),new LatLng(-127,128)]]
    const tri={options:{fill:true,fillOpacity:1,fillColor:'#ff1100',weight:0},getLatLngs:()=>ring}
    map.layers=[tri,{options:{weight:24,opacity:0},getLatLngs:()=>ring[0]}]
    const regions=new ThreeRegionBoundaries(map,scene,new GroundOverlayPaths(terrain),layer=>layer===tri)
    regions.update(true)
    assert.equal(regions.group.children.length,1)
    const face=regions.group.children[0]
    assert(face.material.depthTest);assert(face.geometry.index.count>=3)
    assert.equal(face.material.color.getHexString(),'ff1100')
    tri.options.fillOpacity=0;regions.update(true)
    assert.equal(regions.group.children.length,0)
    regions.dispose()
  })
  await test('first-person regions keep pixel-width colored strokes, dark outlines, terrain depth and cached geometry',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const ring=[[new LatLng(0,0),new LatLng(0,3),new LatLng(-3,3),new LatLng(-3,0)]]
    const original={options:{className:'demo-map-capture',color:'#01ff84',opacity:.9,dashArray:'0'},getLatLngs:()=>ring}
    map.layers=[original]
    const ground={metersPerMapUnit:4.6875,exaggeration:1,displayRevision:0,toWorld:(lat,lng)=>new THREE.Vector3(lng*4.6875,5+ground.displayRevision,-lat*4.6875)}
    const regions=new ThreeRegionBoundaries(map,scene,new GroundOverlayPaths(ground))
    regions.update(false);assert.equal(regions.group.visible,false)
    regions.update(true);assert.equal(regions.group.children.length,2)
    const [outline,line]=regions.group.children,geometry=line.geometry
    assert(line.material.depthTest);assert.equal(line.material.depthWrite,false);assert(line.material.polygonOffset)
    assert.equal(line.geometry,outline.geometry)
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
    ground.displayRevision++;regions.update(true);assert.notEqual(regions.group.children[1].geometry,geometry);assert.equal(released,1)
    assert.equal(regions.group.children[1].geometry.getAttribute('instanceStart').getY(1),6)
    regions.update(false);assert.equal(regions.group.visible,false)
    regions.dispose();assert.equal(scene.children.length,0)
  })
  await test('all three region types retain their colors/dashes and follow source style, visibility and disposal',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const create=(className,color,dashArray)=>{
      const ring=[[new LatLng(0,0),new LatLng(0,3),new LatLng(-3,3)]]
      return {options:{className,color,dashArray,weight:3},getLatLngs:()=>ring}
    }
    map.layers=[create('demo-map-activity','#e0453a','6 4'),create('demo-map-capture','#f4cf67','0'),create('demo-map-frontline','#01ff84','10 7')]
    const regions=new ThreeRegionBoundaries(map,scene,new GroundOverlayPaths({metersPerMapUnit:1,exaggeration:1,displayRevision:0,toWorld:(lat,lng)=>new THREE.Vector3(lng,0,-lat)}))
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
    for(const layer of map.layers)map.fire('layerremove',{layer})
    map.layers=[];regions.update(true);assert.equal(regions.group.children.length,0)
    regions.dispose();assert.equal(scene.children.length,0)
  })

  await test('support ranges share a terrain-draped circle in world metres and a depth-tested first-person outline',()=>{
    const map=new MapStub(),scene=new THREE.Scene()
    const metersPerMapUnit=4.6875
    let center=new LatLng(-128,128),radius=30
    const terrain={metersPerMapUnit,exaggeration:1,displayRevision:0,toWorld(lat,lng){
      const x=(lng-128)*metersPerMapUnit,z=(-lat-128)*metersPerMapUnit
      return new THREE.Vector3(x, .15*x-.1*z+this.displayRevision,z)
    }}
    const paths=new GroundOverlayPaths(terrain)
    const ring={options:{className:'field-support-damage-range damage-range-30 field-support-placement-range',color:'#f4cf67',dashArray:'7 5'},
      getLatLng:()=>center,getRadius:()=>radius/metersPerMapUnit}
    map.layers=[ring]
    const originalPath=paths.circle(ring)
    assert.equal(paths.circle(ring),originalPath)
    for(const p of originalPath.points){
      assert(Math.abs(Math.hypot(p.x,p.z)-30)<1e-9)
      assert(Math.abs(p.y-(.15*p.x-.1*p.z))<1e-9)
    }
    const regions=new ThreeRegionBoundaries(map,scene,paths)
    regions.update(true)
    const initial=regions.group.children[1]
    assert(initial.material.depthTest&&initial.material.dashed)
    const before=initial.geometry.getAttribute('instanceStart')
    assert.equal(before.getX(0),30)
    assert(Math.abs(before.getY(0)-4.5)<1e-6)
    terrain.displayRevision++;regions.update(true)
    const refined=regions.group.children[1]
    assert.equal(paths.circle(ring),originalPath)
    assert.notEqual(initial.geometry,refined.geometry)
    assert(Math.abs(refined.geometry.getAttribute('instanceStart').getY(0)-5.5)<1e-6)
    center=new LatLng(-126,130);radius=15;regions.update(true)
    const moved=regions.group.children[1].geometry.getAttribute('instanceStart')
    assert(Math.abs(moved.getX(0)-(2*metersPerMapUnit+15))<1e-6)
    assert(Math.abs(moved.getZ(0)+2*metersPerMapUnit)<1e-6)
    map.fire('layerremove',{layer:ring});assert.equal(regions.group.children.length,0)
    regions.dispose()
  })

  const exploreCamera=new THREE.PerspectiveCamera(43,1.6,1,8000),exploreTarget=new THREE.Vector3(0,0,0),element=new ElementStub(),modes=[]
  exploreCamera.position.set(10,100,100);exploreCamera.lookAt(exploreTarget)
  const original=exploreCamera.position.clone(),ground=(x,z)=>10+x*.02+z*.03
  const explorer=new ExplorerCamera(exploreCamera,element,exploreTarget,ground,()=>{},mode=>modes.push(mode))
  await test('switching to walking drops from the tactical eye, not the look target, and clamps only off-map positions',()=>{
    const startTarget=exploreTarget.clone(),heading=exploreCamera.getWorldDirection(new THREE.Vector3()).setY(0).normalize()
    explorer.enter();assert.equal(exploreCamera.position.x,original.x);assert.equal(exploreCamera.position.z,original.z)
    assert(Math.abs(exploreCamera.position.y-ground(original.x,original.z)-1.7)<1e-6)
    assert(exploreCamera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().distanceTo(heading)<1e-9)
    explorer.exit();assert(exploreCamera.position.equals(original));assert(exploreTarget.equals(startTarget))
    exploreCamera.position.set(720,1050,-700);exploreCamera.lookAt(exploreTarget)
    explorer.enter();assert.deepEqual(exploreCamera.position.toArray(),[598,ground(598,-598)+1.7,-598])
    explorer.exit();assert.deepEqual(exploreCamera.position.toArray(),[720,1050,-700])
    exploreCamera.position.copy(original);exploreCamera.lookAt(exploreTarget)
  })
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
  await test('Space tap jumps once, acceleration is 10 m/s², and a ceiling triggers a descent without held keys',()=>{
    for(const hz of [30,60,120]){
      const camera=new THREE.PerspectiveCamera(),target=new THREE.Vector3(),element=new ElementStub()
      camera.position.set(0,10,10)
      const walker=new ExplorerCamera(camera,element,target,()=>0,()=>{},()=>{})
      walker.enter()
      key('Space');key('Space','keyup')
      const y0=camera.position.y
      for(let i=0;i<hz/2;i++) assert(walker.update(1/hz))
      assert(Math.abs(camera.position.y-y0-(4.5*.5-5*.5*.5))<1e-6)
      for(let i=0;i<hz;i++) walker.update(1/hz)
      assert.equal(camera.position.y,y0);assert(!walker.update(1/hz))
      key('Escape');key('Space')
      for(let i=0;i<hz*2;i++){key('Space','keydown',{repeat:true});walker.update(1/hz)}
      assert.equal(camera.position.y,y0);assert.equal(walker.mode,'walk')
      key('Space','keyup');walker.dispose()
    }
    const camera=new THREE.PerspectiveCamera(),walker=new ExplorerCamera(camera,new ElementStub(),new THREE.Vector3(),()=>0,()=>{},()=>{},
      (_,to)=>to.clone().setY(Math.min(to.y,1.85)))
    camera.position.set(0,5,10);walker.enter();key('Space');key('Space','keyup')
    assert(walker.update(.05));assert.equal(camera.position.y,1.85)
    assert(walker.update(.05));assert(camera.position.y<1.85)
    for(let i=0;i<20;i++)walker.update(.05)
    assert.equal(camera.position.y,1.7);walker.dispose()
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
    },down=(x,y,button=0)=>{const event=new Event('pointerdown',{cancelable:true});Object.assign(event,{button,clientX:x,clientY:y});element.dispatchEvent(event)}
    explorer.enter();let before=camera.quaternion.clone()
    document.pointerLockElement=element;document.dispatchEvent(new Event('pointerlockchange'))
    move({movementX:3000});assert(camera.quaternion.angleTo(before)<1e-7)
    move({movementX:20});assert(Math.abs(camera.quaternion.angleTo(before)-.05)<1e-6)
    before=camera.quaternion.clone()
    move({movementX:5000,movementY:2000});move({movementX:NaN});assert(camera.quaternion.angleTo(before)<1e-7)
    move({movementX:8});assert(Math.abs(camera.quaternion.angleTo(before)-.02)<1e-6)
    explorer.setBearing(179);before=camera.quaternion.clone();move({movementX:-20})
    assert(Math.abs(camera.quaternion.angleTo(before)-.05)<1e-6)
    key('KeyW');down(100,100,2);assert.equal(document.pointerLockElement,null);assert.equal(explorer.mode,'walk')
    document.dispatchEvent(new Event('pointerlockchange'))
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
    key('Escape');assert.equal(document.pointerLockElement,null);assert.equal(explorer.mode,'walk')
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
  let height=20
  const scene=new THREE.Scene(),toWorld=(lat,lng)=>new THREE.Vector3((lng-128)*4.6875,height,(-lat-128)*4.6875)
  const layer=new ThreeGroundLayer({scene,toWorld,sampleHeight:()=>height,invalidate(){}})
  const vehicle={uid:'manual',name:'M1A4主战坦克',category:'tank',side:'attack',lat:-128,lng:128,rotation:0}
  const props={view:'attack',state:{vehicles:{attack:[vehicle,{...vehicle,uid:'refresh',sourceType:'vehicle-refresh',lat:-125}],defense:[]}},wargame:{enabled:true},operators:[{uid:'op',side:'attack',team:'A',lat:-130,lng:130}],teams:[],buildings:[],fieldSupports:[],layers:{vehicleRefresh:true},modeStageId:'S1',capturedStageIndex:0,stages:[],modeData:{stages:[{id:'S1',points:[{name:'A'}]},{id:'S2',points:[{name:'B'}]}],vehicleRefreshPoints:[{uid:'r',lat:-122,lng:131}],vehicleRefreshRules:[{uid:'rule',refreshPointUid:'r',objective:'A'}]}}
  await test('manual and refreshed vehicle deployments share one lazy model load and both generate grounded source meshes and rings',async()=>{
    assert.equal(fetches.length,0);layer.update(props);await Promise.all(layer.pending.values());await Promise.resolve();await Promise.resolve()
    assert.equal(fetches.filter(url=>url.endsWith('/mbt.json')).length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:manual').children.length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:refresh').children.length,1)
    assert.equal(layer.group.getObjectByName('deployed-vehicle:manual').children[0].geometry,layer.group.getObjectByName('deployed-vehicle:refresh').children[0].geometry)
    const ring=layer.group.getObjectByName('ground-ring:refresh:r');assert(ring)
    assert(Math.abs(ring.geometry.getAttribute('position').getY(0)-20)<.001)
    layer.update(props);assert.equal(fetches.length,2)
    const before=JSON.stringify(props),preview=new Event('mobile-route-anchor-drag')
    preview.detail={kind:'vehicle',uid:'manual',lat:-118,lng:140};window.dispatchEvent(preview)
    assert(layer.group.getObjectByName('deployed-vehicle:manual').position.distanceTo(toWorld(-118,140))<.001)
    assert.equal(JSON.stringify(props),before)
  })
  await test('vehicle feet and position rings re-ground on terrain-only changes even at a fixed zoom',()=>{
    const camera=new THREE.PerspectiveCamera(43,1.6,1,8000)
    camera.position.set(0,18,24);camera.lookAt(0,0,0);camera.updateMatrixWorld()
    layer.updateFrame(camera,625,0,1)
    const ring=layer.group.getObjectByName('ground-ring:vehicle:manual').geometry.getAttribute('position')
    const mesh=layer.group.getObjectByName('deployed-vehicle:manual')
    assert.equal(ring.getY(0),20);assert.equal(mesh.position.y,20)
    height=22;layer.updateFrame(camera,625,1,1)
    assert.equal(ring.getY(0),22);assert.equal(mesh.position.y,22)
  })
  await test('vehicle move/rotation and stage/layer changes update the model/rings without changing shared tactical data',()=>{
    const source=JSON.stringify(props)
    const moved=structuredClone(props);moved.state.vehicles.attack[0].lat=-100;moved.state.vehicles.attack[0].rotation=90;moved.modeStageId='S2'
    layer.update(moved)
    const mesh=layer.group.getObjectByName('deployed-vehicle:manual');assert(mesh.position.distanceTo(toWorld(-100,128))<.001);assert(Math.abs(mesh.rotation.y)<1e-9)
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
