import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three'
import { ExplorerCamera } from '../src/three/ExplorerCamera.ts'
import { TacticalTouch } from '../src/three/TacticalTouch.ts'
import { AdaptiveQuality } from '../src/three/AdaptiveQuality.ts'
import { RenderScheduler } from '../src/three/RenderScheduler.ts'

function scene(t) {
  globalThis.window = new EventTarget()
  globalThis.document = new EventTarget()
  document.hidden = false
  const canvas = new EventTarget(), captured = new Set(), events=[]
  canvas.getBoundingClientRect=()=>({width:800,height:400})
  canvas.setPointerCapture=id=>captured.add(id)
  canvas.hasPointerCapture=id=>captured.has(id)
  canvas.releasePointerCapture=id=>captured.delete(id)
  const camera = new PerspectiveCamera(43,2,1,8000)
  const controls = {target:new Vector3(),minDistance:15,maxDistance:2600,maxPolarAngle:Math.PI*.485,
    update(){camera.lookAt(this.target)}}
  camera.position.set(0,60,80)
  controls.update()
  const rig = {camera,controls,canvas,enabled:()=>true,editing:()=>false,
    floor:()=>0,edge:()=>600,begin:()=>events.push('begin'),end:()=>events.push('end'),
    down:()=>events.push('down'),move:()=>events.push('move'),up:()=>events.push('up'),
    cancel:()=>events.push('cancel'),invalidate:()=>{}}
  const gesture=new TacticalTouch(rig)
  t.after(()=>gesture.dispose())
  function send(type,id,x,y,target=canvas) {
    const ev = Object.assign(new Event('pointer'+type,{cancelable:true}), {pointerId:id,pointerType:'touch',clientX:x,clientY:y,button:0})
    Object.defineProperty(ev,'target',{value:target})
    ;(type==='move'?canvas:document).dispatchEvent(ev)
    return ev.defaultPrevented
  }
  return {send,camera,controls,events,canvas,rig,gesture}
}

test('touch: taps forward exactly one click, dragging pans without a map action', t=>{
  const {camera,controls,events,send}=scene(t)
  assert.ok(send('down',1,40,60))
  send('up',1,40,60)
  assert.deepEqual(events.splice(0),['begin','down','up','end'])
  send('down',1,40,60);send('move',1,140,60);send('up',1,140,60)
  assert.ok(camera.position.x<0)
  assert.deepEqual(camera.position.clone().sub(controls.target).toArray(),[0,60,80])
  assert.deepEqual(events,['begin','end'])
})

test('touch: a map press can dismiss open panels without forwarding a second input',t=>{
  const {send,events}=scene(t)
  let dismissed=0
  document.addEventListener('pointerdown',()=>{dismissed++},true)
  assert.ok(send('down',8,100,60))
  send('up',8,100,60)
  assert.equal(dismissed,1)
  assert.deepEqual(events,['begin','down','up','end'])
})

test('touch: two fingers tilt, twist and zoom even with an editing tool; release does not draw',t=>{
  const {camera,controls,events,send,rig}=scene(t)
  rig.editing=()=>true
  send('down',1,20,100);send('down',2,120,100)
  send('move',1,20,130);send('move',2,120,130)
  assert.ok(camera.position.y<60)
  send('move',2,180,140)
  assert.ok(camera.position.distanceTo(controls.target)<80)
  assert.ok(Math.abs(camera.position.x)>1)
  send('up',1,20,130);const last=camera.position.clone()
  send('move',2,300,200);send('up',2,300,200)
  assert.ok(last.equals(camera.position));assert.deepEqual(events,['begin','end'])
})

test('touch: pure twist at the top-down limit preserves pitch and zoom in either event order', t=>{
  const {camera,controls,events,send}=scene(t)
  for (const reverse of [false,true]) {
    camera.position.set(0,100,.001)
    controls.update()
    send('down',1,50,100);send('down',2,150,100)
    const steps=[[1,100,50],[2,100,150]]
    for(const step of reverse ? steps.reverse() : steps) send('move',...step)
    assert.ok(Math.abs(camera.position.y-100)<1e-7)
    assert.ok(Math.abs(Math.atan2(camera.position.x,camera.position.z)-Math.PI/2)<1e-6)
    send('up',1,100,50);send('up',2,100,150)
    assert.deepEqual(events.splice(0),['begin','end'])
  }
})

test('touch: one stationary thumb can pivot the view and re-grip without a new pan',t=>{
  const {camera,controls,events,send}=scene(t)
  send('down',1,100,100);send('down',2,200,100)
  send('move',2,100,200)
  assert.ok(camera.position.distanceTo(new Vector3(80,60,0))<1e-6)
  send('up',2,100,200)
  send('move',1,110,110)
  assert.ok(controls.target.equals(new Vector3()))
  send('down',3,210,110);send('move',3,110,10)
  assert.ok(camera.position.distanceTo(new Vector3(0,60,80))<1e-6)
  send('up',1,110,110);send('up',3,110,10)
  assert.deepEqual(events,['begin','end'])
})

test('touch: a map label receives a tap once, never during a drag, pair or cancellation', t=>{
  const {camera,events,send,rig}=scene(t)
  const label=new EventTarget()
  let taps=0
  rig.markerTap=ev=>ev.target===label ? ()=>{ taps++ } : null
  send('down',1,50,100,label);send('up',1,50,100)
  assert.equal(taps,1)
  send('down',2,50,100,label);send('move',2,150,100);send('up',2,150,100)
  assert.ok(camera.position.x<0)
  send('down',3,50,100,label);send('down',4,150,100,label)
  send('move',4,50,200);send('up',4,50,200);send('up',3,50,100)
  assert.ok(Math.abs(camera.position.z)<1e-6)
  send('down',5,50,100,label);send('cancel',5,50,100)
  assert.equal(taps,1)
  assert.deepEqual(events,['begin','end','begin','end','begin','end','begin','cancel','end'])
})

test('touch: a held marker excludes the camera, editing is single-owner and cancellation recovers',t=>{
  const {events,send,rig}=scene(t)
  send('down',41,30,30,new EventTarget())
  send('down',42,70,90);send('move',42,160,130);send('up',42,160,130);send('up',41,30,30)
  assert.deepEqual(events,[])
  rig.editing=()=>true
  send('down',1,20,20);send('move',1,60,50);send('down',2,130,30)
  send('up',2,130,30);send('cancel',1,60,50)
  assert.deepEqual(events.splice(0),['begin','down','move','cancel','end'])
  send('down',3,60,50);send('up',3,60,50)
  assert.deepEqual(events,['begin','down','up','end'])
})

test('analog walk, look, jump and flight use the same eye and stop when interrupted',t=>{
  const {camera,canvas,controls}=scene(t)
  const explorer=new ExplorerCamera(camera,canvas,controls.target,()=>0,()=>{},()=>{})
  t.after(()=>explorer.dispose())
  explorer.enter()
  const from=camera.position.clone()
  explorer.setStick(0,.5);explorer.update(.05)
  assert.ok(Math.abs(camera.position.distanceTo(from)-.1125)<1e-5)
  explorer.lookBy(50,0)
  assert.ok(Math.abs(camera.quaternion.y)>.04)
  explorer.jump();explorer.update(.04)
  assert.ok(camera.position.y>1.7)
  explorer.toggleFlight();explorer.hold('rise',true);explorer.hold('fast',true)
  explorer.update(.04);assert.ok(camera.position.y>2.5)
  window.dispatchEvent(new Event('blur'))
  const frozen=camera.position.clone()
  assert.equal(explorer.update(.05),false)
  assert.ok(camera.position.equals(frozen))
  explorer.exit();assert.deepEqual(camera.position.toArray(),[0,60,80])
})

test('jump pad: independent stick, look and double taps switch flight in both directions',t=>{
  const {camera,canvas,controls}=scene(t)
  const explorer=new ExplorerCamera(camera,canvas,controls.target,()=>0,()=>{},()=>{})
  t.after(()=>explorer.dispose())
  explorer.enter()
  explorer.setStick(0,1); explorer.hold('fast',true)
  const start=camera.position.clone()
  explorer.pressJump('pad',100)
  explorer.lookBy(50,10)
  explorer.update(.04)
  assert.ok(camera.position.z<start.z && camera.position.y>start.y)
  explorer.pressJump('pad',310)
  assert.equal(explorer.mode,'fly')
  explorer.hold('rise',true)
  const inAir=camera.position.clone()
  explorer.update(.04)
  assert.ok(camera.position.z<inAir.z && camera.position.y>inAir.y)
  explorer.hold('rise',false)
  explorer.pressJump('pad',430)
  assert.equal(explorer.mode,'fly')
  explorer.pressJump('pad',620)
  assert.equal(explorer.mode,'walk')
  const descent=camera.position.clone()
  explorer.update(.04)
  assert.ok(camera.position.z<descent.z && camera.position.y<descent.y)
})

test('jump pad: cancellation, delayed taps, mixed input and blur cannot trigger flight',t=>{
  const {camera,canvas,controls}=scene(t)
  const explorer=new ExplorerCamera(camera,canvas,controls.target,()=>0,()=>{},()=>{})
  t.after(()=>explorer.dispose())
  explorer.enter()
  explorer.pressJump('pad',100);explorer.cancelPadTap()
  explorer.pressJump('pad',200);explorer.pressJump('pad',680)
  explorer.pressJump('keyboard',700);explorer.pressJump('pad',720)
  window.dispatchEvent(new Event('blur'))
  explorer.pressJump('pad',800)
  assert.equal(explorer.mode,'walk')
})

test('mobile render budgets cap continuous work and do not poll an idle or hidden scene',()=>{
  const quality=new AdaptiveQuality('light',()=>{},true)
  for (const [mode,limit,texture] of [['light',30,1024],['balanced',45,1536],['sharp',60,3072]]) {
    quality.setMode(mode)
    assert.ok(quality.textureLimit<=texture)
    const q=new Map()
    let id=0,frames=0,visible=true,moving=true
    const scheduler=new RenderScheduler(()=>{frames++;return moving},()=>visible,
      request=>{q.set(++id,request);return id},key=>q.delete(key))
    scheduler.frameInterval=()=>quality.frameInterval
    scheduler.invalidate()
    const tick = i=>{
      assert.equal(q.size,1)
      const callback=q.values().next().value
      q.clear()
      callback(i*1000/60)
    }
    for(let i=0;i<60;i++) tick(i)
    assert.equal(frames,limit)
    moving=false
    tick(60)
    assert.equal(q.size,0)
    visible=false
    scheduler.invalidate()
    assert.equal(q.size,0)
    scheduler.dispose()
  }
  const desktop=new AdaptiveQuality('sharp',()=>{})
  assert.equal(desktop.frameInterval,0)
  assert.equal(desktop.textureLimit,Infinity)
})
