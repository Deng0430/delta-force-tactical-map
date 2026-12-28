const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const test=require('node:test'),THREE=require('three'),ts=require('typescript')
const source=fs.readFileSync(path.join(__dirname,'../src/three/TacticalCameraKeys.ts'),'utf8')
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const almost=(a,b)=>assert(Math.abs(a-b)<1e-7,a+' != '+b)
const look=(camera)=>camera.getWorldDirection(new THREE.Vector3())

class Surface {
  listeners=new Map()
  addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn)}
  removeEventListener(type,fn){this.listeners.get(type)?.delete(fn)}
  send(type,event={}){for(const fn of this.listeners.get(type)??[])fn(event)}
  get listenerCount(){return [...this.listeners.values()].reduce((sum,list)=>sum+list.size,0)}
}
class Element {
  constructor(tag){this.tag=tag}
  closest(selector){return selector.split(',').map(x=>x.trim()).includes(this.tag)?this:null}
}

function fixture({position=[0,100,100],target=[0,0,0],floor=-10,height=800,maxDistance=2600}={}){
  const window=new Surface(),document=new Surface(),timers=new Map()
  let now=0,seq=0,pending=false,enabled=true
  document.hidden=false;document.activeElement=new Element('canvas')
  document.modal=false;document.querySelector=()=>document.modal?{}:null
  window.setTimeout=(fn,ms)=>{timers.set(++seq,{fn,at:now+ms});return seq}
  window.clearTimeout=id=>timers.delete(id)
  const camera=new THREE.PerspectiveCamera(43,1,1,8000), center=new THREE.Vector3(...target)
  camera.position.set(...position);camera.lookAt(center)
  const pixelScale=2*camera.position.distanceTo(center)*Math.tan(THREE.MathUtils.degToRad(43)/2)/height
  const rig={target:center,minDistance:15,maxDistance,maxPolarAngle:Math.PI*.485}
  const module={exports:{}}
  vm.runInNewContext(code,{module,exports:module.exports,require,window,document,Element,performance:{now:()=>now}})
  const motion=new module.exports.TacticalCameraKeys(camera,rig,()=>height,()=>floor,()=>enabled,()=>{pending=true})
  function key(type,code,options={}){
    const event={code,key:code.startsWith('Key')?code.slice(3).toLowerCase():code.startsWith('Control')?'Control':code==='Space'?' ':code,
      target:document.activeElement,repeat:false,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,defaultPrevented:false,
      preventDefault(){this.defaultPrevented=true},composedPath(){return [this.target]},...options}
    window.send(type,event);return event
  }
  function frame(at){
    for(const [id,job] of timers)if(job.at<=at){now=job.at;timers.delete(id);job.fn()}
    now=at
    if(pending){pending=motion.update(now);camera.lookAt(center)}
  }
  return {camera,center,pixelScale,document,window,timers,frame,motion,enabled:value=>{enabled=value},
    down:(code,opts)=>key('keydown',code,opts),up:(code,opts)=>key('keyup',code,opts),get pending(){return pending}}
}

test('WASD holds in frame time (720 px/s), not in key repeat time, and stops on release',()=>{
  for(const fps of [30,60,120]){
    const f=fixture()
    assert(f.down('KeyW',{key:'z'}).defaultPrevented,'physical key on non-US layout')
    for(let i=1;i<=fps;i++){
      if(i%4===0)f.down('KeyW',{repeat:true})
      f.frame(i*1000/fps)
    }
    almost(-f.center.z/f.pixelScale,720);almost(f.camera.position.y,100)
    almost(f.camera.position.distanceTo(f.center),Math.sqrt(20000))
    const stopped=f.camera.position.clone()
    f.up('KeyW');f.frame(1017);f.frame(1034)
    assert(f.camera.position.equals(stopped));assert.equal(f.pending,false)
    f.motion.dispose()
  }
})

test('WASD still uses screen heading overhead; diagonals are normalized and Shift changes speed',()=>{
  const f=fixture({position:[100,100,.01]})
  const start=f.camera.position.clone(),right=new THREE.Vector3(1,0,0).applyQuaternion(f.camera.quaternion).setY(0).normalize()
  f.down('KeyD');f.down('KeyW');f.frame(40)
  const delta=f.camera.position.clone().sub(start)
  almost(delta.length()/f.pixelScale,720*.04);almost(delta.dot(right),delta.length()/Math.SQRT2)
  f.up('KeyW');f.down('ShiftLeft',{key:'Shift',shiftKey:true})
  const before=f.center.clone()
  f.frame(80);almost(f.center.distanceTo(before)/f.pixelScale,2140*.04)
  f.motion.dispose()
  const top=fixture({position:[0,100,.01]})
  top.down('KeyW');top.frame(20);assert(top.center.z<-1);almost(top.camera.position.y,100)
  top.motion.dispose()
})

test('quick tap nudges once, a long frame is capped, and releasing an opposite key wakes movement',()=>{
  const f=fixture()
  f.down('KeyD');f.up('KeyD');f.frame(15)
  almost(f.center.x/f.pixelScale,12);assert.equal(f.pending,false)
  f.down('KeyD');f.frame(1015);almost(f.center.x/f.pixelScale,48)
  f.down('KeyA');f.frame(1032);assert.equal(f.pending,false)
  f.up('KeyA');assert(f.pending);f.frame(1049)
  assert(f.center.x/f.pixelScale>48)
  f.motion.dispose()
})

test('Space and Ctrl translate only the camera height, keep its view direction, and respect the ground',()=>{
  const f=fixture({position:[60,40,100],floor:25})
  const direction=look(f.camera)
  const checkPose=()=>{
    almost(look(f.camera).distanceTo(direction),0)
    almost(f.camera.position.x,60);almost(f.camera.position.z,100)
    almost(f.center.y,0)
  }
  f.down('Space');f.frame(40)
  assert(f.camera.position.y>40);checkPose()
  f.up('Space')
  const high=f.camera.position.y
  const ctrl=f.down('ControlLeft',{ctrlKey:true})
  assert.equal(ctrl.defaultPrevented,false)
  f.frame(199);almost(f.camera.position.y,high)
  f.frame(200);f.frame(225);assert(f.camera.position.y<high);checkPose()
  for(let t=275;t<=2000;t+=50){f.frame(t);checkPose()}
  almost(f.camera.position.y,27)
  assert.equal(f.pending,false);f.up('ControlLeft');f.motion.dispose()
})

test('overhead and shallow views retain their angles through both orbit distance limits',()=>{
  for(const position of [[0,40,.01],[30,6,100]]){
    const f=fixture({position,maxDistance:180})
    const direction=look(f.camera)
    const checkPose=()=>{
      almost(look(f.camera).distanceTo(direction),0)
      almost(f.camera.position.x,position[0]);almost(f.camera.position.z,position[2])
    }
    f.down('Space')
    for(let t=50;t<=2500;t+=50){f.frame(t);checkPose()}
    almost(f.camera.position.distanceTo(f.center),180);assert.equal(f.pending,false)
    f.up('Space');f.down('ControlRight',{ctrlKey:true})
    for(let t=2550;t<=9500;t+=50){f.frame(t);checkPose()}
    almost(f.camera.position.distanceTo(f.center),15);assert.equal(f.pending,false)
    f.up('ControlRight');f.motion.dispose()
  }
})

test('Ctrl+drag and Ctrl+shortcut cancel descent; key repeats cannot restart it',()=>{
  const f=fixture()
  f.down('ControlRight',{ctrlKey:true})
  f.frame(40);f.document.send('pointerdown',{pointerId:9});f.frame(300)
  f.document.send('pointerup',{pointerId:9})
  f.down('ControlRight',{ctrlKey:true,repeat:true});f.frame(500)
  almost(f.camera.position.y,100)
  f.up('ControlRight')
  f.down('ControlLeft',{ctrlKey:true})
  const copy=f.down('KeyC',{ctrlKey:true})
  assert.equal(copy.defaultPrevented,false)
  f.frame(1000);almost(f.camera.position.y,100)
  f.up('ControlLeft')
  f.motion.dispose()
})

test('text, focused buttons, IME, dialogs and first-person mode retain their own inputs',()=>{
  const f=fixture()
  for(const tag of ['input','textarea','[role="textbox"]','button','a[href]']){
    const target=new Element(tag)
    assert.equal(f.down('Space',{target}).defaultPrevented,false)
  }
  assert.equal(f.down('KeyW',{isComposing:true}).defaultPrevented,false)
  f.document.modal=true;assert.equal(f.down('KeyW').defaultPrevented,false)
  f.document.modal=false;f.enabled(false);assert.equal(f.down('Space').defaultPrevented,false)
  f.enabled(true);f.down('KeyW');f.window.send('blur')
  f.down('KeyW',{repeat:true});f.frame(100)
  assert.deepEqual(f.center.toArray(),[0,0,0])
  f.motion.dispose()
  assert.equal(f.window.listenerCount+f.document.listenerCount,0)
  assert.equal(f.timers.size,0)
})
