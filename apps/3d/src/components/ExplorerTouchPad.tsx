import { useEffect, useRef, type PointerEvent as ReactPointer } from 'react'
import type { ExplorerCamera } from '../three/ExplorerCamera'

type Hold = 'fast'|'rise'|'descend'
type Props = { camera:ExplorerCamera; flying:boolean }
type Contact = { id:number; x:number; y:number; radius:number }

/** Each thumb owns its pointer. Button holds never steal the look or stick.
 * Movement updates the native camera and knob only, not the React workbench. */
export default function ExplorerTouchPad({camera,flying}:Props) {
  const knob = useRef<HTMLSpanElement>(null)
  const stick = useRef<Contact | null>(null), look = useRef<Contact | null>(null)
  const held = useRef(new Map<Hold,number>())
  useEffect(() => {
    const holds=held.current
    const clear = () => {
      holds.clear(); stick.current=null; look.current=null
      if (knob.current) knob.current.style.transform=''
      camera.releaseTouch()
    }
    window.addEventListener('blur',clear)
    document.addEventListener('visibilitychange',clear)
    return () => {
      clear()
      window.removeEventListener('blur',clear)
      document.removeEventListener('visibilitychange',clear)
    }
  },[camera])
  const move = (event:ReactPointer) => {
    const {clientX:x,clientY:y,pointerId:id}=event
    const base=stick.current, last=look.current
    if (base?.id===id) {
      const dx=x-base.x,dy=y-base.y, length=Math.hypot(dx,dy)
      const scale=length ? Math.min(1,base.radius/length) : 1
      const strength=Math.min(1,Math.max(0,(length/base.radius-.1)/.9))
      if (knob.current) knob.current.style.transform='translate3d('+dx*scale+'px,'+dy*scale+'px,0)'
      camera.setStick(dx*strength/(length||1),-dy*strength/(length||1))
    } else if (last?.id===id) {
      camera.lookBy((x-last.x)*2,(y-last.y)*2)
      last.x=x;last.y=y
    }
  }
  const start = (event:ReactPointer, movement:boolean) => {
    const slot=movement?stick:look
    if (slot.current || event.button!==0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect=event.currentTarget.getBoundingClientRect()
    slot.current={id:event.pointerId, x:movement?rect.left+rect.width/2:event.clientX,
      y:movement?rect.top+rect.height/2:event.clientY,radius:Math.max(1,rect.width*.32)}
    move(event)
  }
  const finish = (event:ReactPointer) => {
    if (look.current?.id===event.pointerId) look.current=null
    if (stick.current?.id===event.pointerId) {
      stick.current=null; camera.setStick(0,0)
      if (knob.current) knob.current.style.transform=''
    }
    held.current.forEach((id,action) => {
      if (id===event.pointerId) { held.current.delete(action);camera.hold(action,false) }
    })
  }
  function hold(action:Hold, label:string, icon:string) {
    return <button key={action} type="button" onPointerDown={event=>{
      if (event.button!==0 || held.current.has(action)) return
      event.currentTarget.setPointerCapture(event.pointerId)
      held.current.set(action,event.pointerId)
      camera.hold(action,true)
    }} onKeyDown={event=>{if (event.key==='Enter'||event.key===' ') camera.hold(action,true)}}
      onKeyUp={()=>camera.hold(action,false)} onBlur={()=>{if(!held.current.has(action)) camera.hold(action,false)}}>
      <i className={'fa-solid fa-'+icon} aria-hidden="true"/>{label}
    </button>
  }
  return <div className="explore-touch" role="group" aria-label="探索控制" onPointerMove={move}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <div className="explore-look" onPointerDown={event=>start(event,false)} aria-hidden="true" />
    <div className="explore-stick" role="group" aria-label="移动摇杆" onPointerDown={event=>start(event,true)}>
      <i className="fa-solid fa-caret-up" aria-hidden="true"/><span ref={knob}/>
    </div>
    <div className="explore-modes">
      <button type="button" onClick={()=>camera.exit()}><i className="fa-solid fa-arrow-left" aria-hidden="true"/>战术视角</button>
      <button type="button" onClick={()=>camera.toggleFlight()}><i className={flying?'fa-solid fa-person-walking':'fa-solid fa-feather'} aria-hidden="true"/>{flying?'步行':'飞行'}</button>
    </div>
    <div className="explore-actions">
      {hold('fast','加速','angles-up')}
      {flying ? <div>{hold('rise','上升','arrow-up')}{hold('descend','下降','arrow-down')}</div>
        : <button type="button" onClick={()=>camera.jump()}><i className="fa-solid fa-arrow-up" aria-hidden="true"/>跳跃</button>}
    </div>
  </div>
}
