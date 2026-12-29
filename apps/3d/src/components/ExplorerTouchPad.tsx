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
    // A switch back to walking unmounts the down button before pointerup.
    if (!flying) held.current.delete('descend')
  }, [flying])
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
    if (slot.current || (event.pointerType!=='touch' && event.button!==0)) return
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
      if (id!==event.pointerId) return
      if (action==='rise' && event.type!=='pointerup') camera.cancelPadTap()
      held.current.delete(action);camera.hold(action,false)
    })
  }
  function hold(action:Hold, label:string, icon:string) {
    const jump=action==='rise'
    const press=(time:number)=>{
      if (jump) camera.pressJump('pad',time)
      if (!jump || camera.mode==='fly') camera.hold(action,true)
    }
    return <button key={action} type="button" className={jump?'explore-jump':undefined}
      title={jump?(flying?'按住上升，双击返回步行':'跳跃，双击切换飞行'):label}
      onPointerDown={event=>{
      if ((event.pointerType!=='touch' && event.button!==0) || held.current.has(action)) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      held.current.set(action,event.pointerId)
      press(event.timeStamp)
    }} onKeyDown={event=>{
      if (event.key!=='Enter' && event.key!==' ') return
      event.preventDefault();event.stopPropagation()
      if (!event.repeat && !held.current.has(action)) press(event.timeStamp)
    }} onKeyUp={event=>{
      if ((event.key==='Enter'||event.key===' ') && !held.current.has(action)) camera.hold(action,false)
    }} onBlur={()=>{if(!held.current.has(action)) camera.hold(action,false)}}
      onClick={event=>{if(jump && event.detail===0) camera.pressJump('pad',event.timeStamp)}}>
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
    </div>
    <div className="explore-actions">
      {hold('fast','加速','angles-up')}
      <div>
        {flying && hold('descend','下降','arrow-down')}
        {hold('rise',flying?'上升':'跳跃','arrow-up')}
      </div>
    </div>
  </div>
}
