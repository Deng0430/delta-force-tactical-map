import * as THREE from 'three'
import type { GraphicsFailureKind } from './GraphicsDiagnostics'

export class MapGraphicsError extends Error {
  constructor(readonly kind:GraphicsFailureKind,message:string){super(message);this.name='MapGraphicsError'}
}
let blockedMessage=''

export function createMapRenderer(canvas: HTMLCanvasElement,
  factory: (options: THREE.WebGLRendererParameters) => THREE.WebGLRenderer = options => new THREE.WebGLRenderer(options)): THREE.WebGLRenderer {
  if(blockedMessage)throw new MapGraphicsError('blocked',blockedMessage)
  let status = ''
  const creationError = (event: Event) => { status = (event as WebGLContextEvent).statusMessage || '' }
  canvas.addEventListener('webglcontextcreationerror', creationError)
  try { return factory({ canvas, antialias: false, powerPreference: 'high-performance' }) }
  catch (reason) {
    const detail = status || (reason instanceof Error ? reason.message : '')
    if(/caused context loss.*blocked|blocked.*context loss/i.test(detail)){
      blockedMessage='浏览器因之前的图形上下文丢失，已封锁此页面创建 WebGL。反复重试不能解除封锁。请先保存工作并完全退出、重新打开浏览器；也可继续使用 2D。这与贴图文件缺失不是同一问题。'+`（${detail.slice(0,240)}）`
      throw new MapGraphicsError('blocked',blockedMessage)
    }
    throw new MapGraphicsError('creation','无法创建 WebGL2 图形上下文。这不一定是硬件加速未开启，也可能是显卡资源不足、驱动限制或 GPU 进程尚未恢复。请先切换 2D；关闭其他 3D 页面后可重试，若仍失败请重启浏览器。' + (detail ? `（${detail.slice(0, 240)}）` : ''))
  } finally { canvas.removeEventListener('webglcontextcreationerror', creationError) }
}

/** StrictMode's trial mount is cancelled before it allocates a GL context. */
export function scheduleMapInit(init:()=>void|(()=>void),request:(cb:FrameRequestCallback)=>number=cb=>requestAnimationFrame(cb),cancel:(id:number)=>void=id=>cancelAnimationFrame(id)):()=>void {
  let stopped=false,cleanup:void|(()=>void)
  const id=request(()=>{if(!stopped)cleanup=init()})
  return ()=>{if(stopped)return;stopped=true;cancel(id);cleanup?.()}
}

/** renderer.dispose alone does not immediately release a browser GL context. */
const released = new WeakSet<THREE.WebGLRenderer>()
export function releaseMapRenderer(renderer: THREE.WebGLRenderer): void {
  if (released.has(renderer)) return
  released.add(renderer)
  try { renderer.dispose() }
  finally {
    try { if (!renderer.getContext().isContextLost()) renderer.forceContextLoss() }
    finally { renderer.domElement.remove() }
  }
}
