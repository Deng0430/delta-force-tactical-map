// Hidden WebGL integration test: one renderer, real fetch/decompression, one
// map at a time. No access to the resource library or the user's app profile.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { serveTrenchAsset } = require('../electron/trench-static.cjs')
const root = path.resolve(__dirname,'..')
const temp = path.join(root, 'tmp/catalog-test')
fs.mkdirSync(temp,{ recursive:true })
app.setPath('userData', path.join(temp,'profile'))
// Don't let destruction of the last test window hide an assertion while
// the Vite server is still shutting down in finally.
app.on('window-all-closed',()=>{})

async function renderCatalog(ids, details) {
  const { THREE, TrenchScene, THREE_MAP_IDS } = await import('/scene.mjs')
  const renderer = new THREE.WebGLRenderer({ antialias:false })
  renderer.setSize(960,600)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  const gl = renderer.getContext(), errors = []
  renderer.debug.onShaderError = (gl, p, vs, fs) => errors.push(gl.getProgramInfoLog(p),gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs))
  const check = (ok, msg) => { if (!ok) throw Error(msg) }
  const aborted = new AbortController()
  const cancelled = new TrenchScene('ascent')
  const pending = cancelled.load(()=>{},aborted.signal)
  cancelled.dispose(); aborted.abort()
  await pending.catch(error=>{if (error.name!=='AbortError') throw error})
  check(cancelled.root.children.length===0,'late objects from cancelled load')
  for (const id of ids.length ? ids : THREE_MAP_IDS) {
    performance.clearResourceTimings()
    const map = new TrenchScene(id), start = performance.now()
    await map.load(()=>{},new AbortController().signal)
    const { stats, metersPerMapUnit, terrain, geometry } = map.manifest
    const requests = performance.getEntriesByType('resource').filter(r=>r.startTime>=start).map(r=>new URL(r.name).pathname)
    const expected = new Set(['manifest.json', terrain.url, geometry.url, ...geometry.additionalUrls,
      terrain.textureUrl, geometry.colorAtlas.colorUrl].map(url=>'/scene/'+id+(id==='trench'?'/compact/':'/')+url))
    if (id==='trench') expected.add('/scene/trench/interactors/zipline-buffers-v1.json')
    check(new Set(requests).size === expected.size && requests.every(url=>expected.has(url) && /\.(?:json|webp)$/.test(url)),
      id+' unexpected scene request: '+requests.join())
    check(map.collision.stats.instances===stats.instances && map.renderStats.triangles===stats.triangles, id+' incomplete instances')
    const material = map.terrainMesh.material
    check(material.map?.image.width===2048 && map.catalogTextureBytes>0, id+' missing surface')
    check(map.heights.every(Number.isFinite) && terrain.maxHeight>terrain.minHeight, id+' height field')
    for (const coords of [[-128,128],[-94,83],[-188,180]]) {
      const v = map.toWorld(...coords)
      const hit = map.raycastSurface(new THREE.Ray(v.clone().setY(1500),new THREE.Vector3(0,-1,0)))
      check(hit && v.distanceTo(hit)<.001 && map.toLatLng(hit).every((c,i)=>Math.abs(c-coords[i])<1e-6), id+' picking: '+JSON.stringify({hit,v}))
    }
    const scene = new THREE.Scene()
    const sun = new THREE.DirectionalLight('#fff7ef',2.45)
    sun.position.set(-600,1200,-500)
    scene.add(map.root, sun, new THREE.HemisphereLight('#e5edf4','#84837b',1.45))
    const camera = new THREE.PerspectiveCamera(43,1.6,1,30000)
    const target = map.toWorld(-128,128)
    const frames = []
    for (const size of [metersPerMapUnit*344,100]) {
      camera.position.copy(target).add(new THREE.Vector3(0,size,size===100 ? 90 : .01))
      camera.lookAt(target)
      camera.updateMatrixWorld()
      map.update(camera,false,()=>{},{viewportHeight:600})
      renderer.render(scene,camera)
      const pixels = new Uint8Array(160*120*4)
      gl.readPixels(400,240,160,120,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      check(!gl.isContextLost() && !gl.getError() && !errors.length, id+' GL errors '+errors.join())
      check(new Set(pixels).size>16 && renderer.info.render.calls>1, id+' empty or untextured')
      frames.push([renderer.info.render.triangles,renderer.info.render.calls])
      if (size!==100) console.log('PREVIEW '+id+' '+renderer.domElement.toDataURL('image/jpeg',.88).split(',')[1])
    }
    if (details) {
      const views = {
        trench: [
          ['wire',[-216,-4.8,-47],[-216,-4.8,-53]],
          ['yard',[-216,2,-27],[-216,-5,-56]],
        ],
        brokentrack: [
          ['boards',[293,7,137],[298,2,145]],
          ['boardsclose',[298,6,143],[298,2.3,145]],
          ['bridge',[267,19,-93],[277,15,-106]],
          ['lowwall',[278,19,-93],[270,14,-96]],
          ['below',[282,16.2,-105],[269,16,-106]],
        ],
      }
      camera.near=.1
      camera.updateProjectionMatrix()
      for (const [name,eye,look] of views[id] || []) {
        camera.position.set(...eye)
        camera.lookAt(...look)
        camera.updateMatrixWorld()
        map.update(camera,false,()=>{},{viewportHeight:600})
        renderer.render(scene,camera)
        check(!gl.isContextLost() && !gl.getError() && !errors.length, name+' GL errors '+errors.join())
        console.log('PREVIEW '+name+' '+renderer.domElement.toDataURL('image/jpeg',.93).split(',')[1])
      }
    }
    map.setMode('height'); check(material.vertexColors && !material.map, id+' height')
    map.setMode('structure'); check(material.wireframe, id+' wireframe')
    map.setMode('material'); check(material.map && !material.wireframe, id+' color')
    const bytes = map.catalogGeometryBytes+map.catalogTextureBytes
    scene.clear(); map.dispose(); renderer.renderLists.dispose()
    check(!map.root.children.length && !map.heights && !renderer.info.memory.geometries && !renderer.info.memory.textures,id+' retained assets')
    console.log('PASS '+JSON.stringify({id,instances:stats.instances,MiB:Math.round(bytes/2**20),frames,ms:Math.round(performance.now()-start)}))
  }
  renderer.dispose()
}

async function switchMaps(explore) {
  const el = s=>document.querySelector(s)
  const waitFor = async (test, name) => {
    const end = performance.now()+20000
    while (!test()) {
      const error = el('.map-region-error')
      if (error || performance.now()>end) throw Error(name+' '+(error?.textContent || document.body.innerText.slice(0,240)))
      await new Promise(resolve=>setTimeout(resolve,60))
    }
  }
  const select = async name=>{
    if (el('.menu-map .map-select-value').textContent===name) return
    el('.menu-map .map-select-btn').click()
    const item = ()=>[...document.querySelectorAll('.map-select-item')].find(n=>n.textContent===name)
    await waitFor(item,'map selector '+name)
    item().click()
    await waitFor(()=>el('.menu-map .map-select-value').textContent===name,'selected '+name)
  }
  await waitFor(()=>el('.startup-notice-enter'),'startup')
  el('.startup-notice-enter').click()
  const three = ()=>el('[aria-label="切换到 3D 视图"]')
  if (document.querySelector('.three-map-canvas') || performance.getEntriesByType('resource').some(r=>new URL(r.name).pathname.startsWith('/scene/'))) throw Error('eager scene load')
  await select('断轨')
  const interiorsReady = () => {
    const images = [...document.querySelectorAll('.map-interior-overlay')]
    return images.length===3 && images.every(img=>img.complete && img.naturalWidth>0)
  }
  await waitFor(interiorsReady,'shared indoor maps')
  const store = JSON.parse(localStorage.getItem('deltaforce-mode-configs-v1'))
  const defaults = store.profiles.find(item=>item.id==='attack-defense').platformMaps.pc
  if (defaults.ascent.stages.length!==5 || defaults.brokentrack.vehicleRefreshRules.length!==5) throw Error('old app data')
  console.log('PASS latest PC defaults, 2D interiors, no eager scene requests')
  let previousContext
  for (const name of explore ? ['堑壕战'] : ['堑壕战','攀升','断层','克劳狄斗兽场','断轨','临界点','烬区','风暴眼','天际港']) {
    await select(name)
    if (previousContext) await waitFor(()=>previousContext.isContextLost(),'release previous scene before '+name)
    if (three().getAttribute('aria-pressed')!=='true') three().click()
    await waitFor(()=>el('.three-projected-map') && el('.three-map-canvas')?.getAttribute('aria-label')===name+' 3D 地图' && !el('.map-3d-loading'),'load '+name)
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const canvas=el('.three-map-canvas')
    if (document.querySelectorAll('.three-projected-map .explorer-minimap').length!==1) throw Error('tactical inset '+name)
    if(document.querySelectorAll('.three-map-canvas').length!==1 || !canvas || canvas.getContext('webgl2').isContextLost()) throw Error('context '+name)
    previousContext=canvas.getContext('webgl2')
    if(el('.map-interior-overlay')) throw Error('flat image covers scene')
    if(name==='断轨'){
      const original = el('.tactical-map')
      el('[aria-label="切换到 2D 视图"]').click()
      await waitFor(()=>interiorsReady() && el('.mode-2d') && !el('.three-projected-map'),'restore indoor maps')
      if(el('.tactical-map')!==original) throw Error('recreated Leaflet instance')
      if(el('.three-map-canvas')!==canvas || previousContext.isContextLost() || getComputedStyle(canvas).visibility!=='hidden' ||
          el('.explorer-minimap')) throw Error('inactive scene was destroyed or left visible')
      let loading=false
      const observer=new MutationObserver(changes=>{
        for(const change of changes) for(const node of change.addedNodes) if(node.matches?.('.map-3d-loading')) loading=true
      })
      observer.observe(el('.map-workspace'),{childList:true,subtree:true})
      three().click()
      await waitFor(()=>el('.three-projected-map .explorer-minimap'),'reuse 3D scene')
      observer.disconnect()
      if(loading || canvas!==el('.three-map-canvas') || previousContext.isContextLost()) throw Error('reloaded cached scene')
      console.log('PASS same-map 3D canvas and GL context reused without a loading screen')
      el('[aria-label="切换到 2D 视图"]').click()
      await waitFor(()=>el('.mode-2d') && !el('.three-projected-map'),'park scene before map change')
    }
    console.log('PASS UI '+name+' '+canvas.width+'x'+canvas.height)
  }
  if (explore) {
    globalThis.tacticalInset=el('.explorer-minimap')
    // Ignore interpolation noise from the basemap; compare the position
    // and area of the actual heading/viewport and objective ink.
    globalThis.insetInk=()=>{
      const c=el('.explorer-minimap'),buf=c.getContext('2d').getImageData(0,0,c.width,c.height).data
      const ink=[0,0,0,0,0,0]
      for(let i=0;i<buf.length;i+=4) {
        const k=buf[i+1]>175 && buf[i]<75?0:buf[i]>215 && buf[i+1]>150 && buf[i+2]<135?3:-1
        if(k<0) continue
        ink[k]++;ink[k+1]+=(i/4)%c.width;ink[k+2]+=Math.floor(i/4/c.width)
      }
      return ink.map((v,i)=>i%3 ? v/ink[i-i%3] : v)
    }
    globalThis.tacticalInk=globalThis.insetInk()
    el('.three-settings-trigger').click()
    await waitFor(()=>el('.three-settings-view'),'walk settings')
    el('.three-settings-view button:last-child').click()
    await waitFor(()=>el('.three-exploring .explorer-minimap'),'inset')
    el('.three-settings-close').click()
    return
  }
  await select('金字塔')
  await waitFor(()=>three().disabled && el('.mode-2d') && !el('.three-map-canvas'),'2D fallback')
  console.log('PASS UI fallback')
}

async function testExploration(win) {
  const originalSize=win.getContentSize()
  const js=code=>win.webContents.executeJavaScript(code)
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()')
  const wait=async()=>new Promise(resolve=>setTimeout(resolve,350))
  const verify=async label=>{
    await wait()
    win.webContents.invalidate()
    await js('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
    await wait()
    const capture=await win.webContents.capturePage()
    fs.writeFileSync(path.join(temp,label+'.png'),capture.toPNG())
    await js(`(()=>{
      const rect=s=>document.querySelector(s)?.getBoundingClientRect()
      const inset=rect('.explorer-minimap'), compass=rect('.map-rotation-control')
      const scale=rect('.map-metric-scale'), legend=rect('.zone-legend')
      if (scale?.width && legend?.width && scale.left<legend.right && scale.bottom>legend.top && scale.top<legend.bottom)
        throw Error('scale obscures legend')
      if (!inset || !compass || !!document.querySelector('.three-exploring')!==${label.startsWith('walk')}) throw Error('wrong inset mode')
      if (Math.abs(inset.width-inset.height)>.1 || inset.width<90) throw Error('minimap not round '+JSON.stringify(inset))
      const zoom=rect('.leaflet-control-zoom')
      for (const area of [inset,compass,...(zoom?.width?[zoom]:[])]) {
        if (area.top<0 || area.left<0 || area.right>innerWidth || area.bottom>innerHeight) throw Error('control offscreen')
        for (const other of [rect('.toolbar:not(.collapsed)'),rect('.left-panel:not(.collapsed)'),rect('.point-panel:not(.collapsed)'),rect('.collapse-float.left'),rect('.zone-legend'),inset,compass]) {
          if (other && other!==area && other.width && other.height && other.left<area.right && other.right>area.left && other.top<area.bottom && other.bottom>area.top)
            throw Error('exploration controls overlap: '+JSON.stringify({area,other}))
        }
      }
    })()`)
    console.log('PASS walk layout '+label)
  }
  await verify('walk-open')
  if(await js('!!document.querySelector(".left-panel .collapse-btn")')) await click('.left-panel .collapse-btn')
  await verify('walk-closed')
  win.setContentSize(960,560)
  await verify('walk-narrow')
  win.setContentSize(720,400)
  await verify('walk-short')
  await click('.collapse-float.left')
  await verify('walk-short-panels')
  win.setContentSize(...originalSize)
  await wait()
  if (await js('!!document.querySelector(".left-panel .collapse-btn")')) await click('.left-panel .collapse-btn')
  await wait()
  const send=(type,button,x,y)=>win.webContents.sendInputEvent({type,x,y,button,clickCount:1})
  const rightClick=async()=>{
    // sendInputEvent is queued, whereas executeJavaScript can run immediately.
    // Wait for the native contextmenu to reach the canvas before changing tools.
    await js(`document.querySelector('.three-map-canvas').addEventListener('contextmenu',()=>window.rightSeen=true,{once:true});window.rightSeen=false`)
    send('mouseDown','right',720,540); send('mouseUp','right',720,540)
    for(let i=0;i<12;i++){await wait();if(await js('window.rightSeen'))return}
    throw Error('no right click reached canvas')
  }
  await rightClick()
  // A delayed button-up menu belonging to look mode cannot cancel a new tool.
  await js(`document.querySelector('.three-map-canvas').dispatchEvent(new PointerEvent('pointerdown',{button:2,bubbles:true}))`)
  await click('.draw-btn[aria-label="矩形"]')
  await wait()
  await js(`document.querySelector('.three-map-canvas').dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true}))`)
  await wait()
  if(!await js('!!document.querySelector(".three-exploring.drawing-mode")')) throw Error('walk draw state: '+await js(`document.querySelector('.tactical-map').className+' '+document.querySelector('.draw-btn.active')?.ariaLabel`))
  send('mouseDown','left',655,600); await wait()
  send('mouseMove','left',780,745); await wait()
  send('mouseUp','left',780,745)
  await verify('walk-draw')
  if(!await js(`!document.pointerLockElement && !document.querySelector('.draw-btn[aria-label^="撤回"]').disabled`)) throw Error('no drawing committed or pointer relocked')
  await rightClick()
  await wait()
  if(!await js('!!document.querySelector(".three-exploring:not(.drawing-mode)")')) throw Error('right click did not finish drawing in place')
  await click('.three-settings-trigger'); await wait(); await click('.three-settings-view button:first-child'); await wait()
  if(await js(`document.querySelectorAll('.explorer-minimap').length!==1 || document.querySelector('.draw-btn[aria-label^="撤回"]').disabled`)) throw Error('drawing or UI leaked across view switch')
  await click('.three-settings-close')
  await verify('orbit-closed')
  const [same,before,after]=await js(`[document.querySelector('.explorer-minimap')===globalThis.tacticalInset,
    globalThis.tacticalInk,globalThis.insetInk()]`)
  if (!same || before.some((v,i)=>!Number.isFinite(v) || !Number.isFinite(after[i]) ||
      Math.abs(v-after[i])>(i%3 ? 1 : v*.05))) throw Error('tactical inset changed: '+JSON.stringify({same,before,after}))
  win.setContentSize(960,560)
  await verify('orbit-narrow')
  win.setContentSize(720,400)
  await click('.collapse-float.left')
  await verify('orbit-short-panels')
  console.log('PASS walk drawing committed, cursor unlocked and tactical view restored')
  win.setContentSize(...originalSize)
  await wait()
  await js(`(async()=>{
    const el=s=>document.querySelector(s)
    const until=async(test,step)=>{
      const end=performance.now()+20000
      while(!test()){
        if(performance.now()>end) throw Error('history: '+step)
        await new Promise(resolve=>setTimeout(resolve,100))
      }
    }
    const current=()=>JSON.parse(localStorage.getItem('deltaforce-tactical-map-v1')).maps['pc:attack-defense:trench']
    const board = () => current()?.drawings.attack
    const count=()=>JSON.parse(board()).features.length
    const layer=el('.tactical-map'), canvas=el('.three-map-canvas')
    const rect=board()
    if(!rect || count()!==1) throw Error('expected a rectangle')
    el('[aria-label="切换到 2D 视图"]').click()
    await until(()=>el('.mode-2d .leaflet-tile-pane') && !el('.three-projected-map'),'back to flat')
    el('.draw-btn[aria-label^="撤回"]').click()
    await until(()=>count()===0,'undo 3D draw in 2D')
    el('.draw-btn[aria-label^="恢复"]').click()
    await until(()=>board()===rect,'redo original drawing')
    el('[aria-label="复制当前回合"]').click()
    await until(()=>current().wargame.round===2,'copy round')
    el('[aria-label="切换到 3D 视图"]').click()
    await until(()=>el('.three-projected-map') && !el('.map-3d-loading'),'switch to 3D')
    const state=current()
    if(el('.tactical-map')!==layer || el('.three-map-canvas')!==canvas || state.wargame.round!==2 || board()!==rect ||
      Object.values(state.tacticalBuckets.buckets).filter(b=>b.drawings.attack===rect).length!==2)
      throw Error('lost map, drawing or round')
    console.log('PASS 3D draw -> 2D undo/redo, copy round -> 3D with both drawings intact')
  })()`)
}

async function testApp() {
  const {createServer} = await import('vite')
  const server = await createServer({root,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false},cacheDir:path.join(temp,'vite')})
  await server.listen()
  const win = new BrowserWindow({show:false,width:1440,height:900,webPreferences:{partition:'catalog-ui',sandbox:true,backgroundThrottling:false}})
  win.webContents.on('render-process-gone',(_e,reason)=>{console.error(reason);app.exit(1)})
  const intercepted = []
  win.webContents.session.webRequest.onBeforeRequest(({url},done)=>{
    // Simulate a download extension taking over binary model requests.
    const binary = /\/scene\/[^?]+\.(bin|gz)(\?|$)/i.test(url)
    if (binary) intercepted.push(url)
    done({cancel:binary || (/^https?:/.test(url)&&!url.startsWith('http://127.0.0.1:'))})
  })
  win.webContents.session.on('will-download',(event,item)=>{
    event.preventDefault()
    intercepted.push(item.getURL())
  })
  win.webContents.on('console-message',({message})=>{if (/^PASS|Uncaught|WebGLProgram/.test(message)) console.log(message.slice(0,450))})
  try {
    await win.loadURL('http://127.0.0.1:'+server.httpServer.address().port+'/?view=2d')
    const explore=process.argv.includes('--walk')
    await win.webContents.executeJavaScript('('+switchMaps.toString()+')('+explore+')')
    if (explore) await testExploration(win)
    await win.loadURL('http://127.0.0.1:'+server.httpServer.address().port+'/mode-config.html')
    await win.webContents.executeJavaScript(`(async()=>{
      const end=performance.now()+15000
      while (!document.querySelector('.mode-workbench .leaflet-container')) {
        if (performance.now()>end) throw Error('standalone mode editor did not mount')
        await new Promise(resolve=>setTimeout(resolve,100))
      }
      console.log('PASS shared standalone mode editor')
    })()`)
    if (intercepted.length) throw Error('Unexpected download: '+intercepted.join(', '))
    console.log('PASS UI scene requests avoid download interception')
  } finally { win.destroy(); await server.close() }
}

app.whenReady().then(async()=>{
  if (process.argv.includes('--ui')) { await testApp(); app.exit(0); return }
  const {build} = await import('rolldown')
  const entry = path.join(root,'tmp/catalog-test/entry.mjs')
  const {output} = await build({input:entry,write:false,output:{format:'esm'},plugins:[{
    name:'fixture',
    resolveId(id){ if (id===entry) return entry },
    load(id){ if(id===entry) return "export * as THREE from 'three'; export {TrenchScene} from '../../src/three/TrenchScene'; export {THREE_MAP_IDS} from '../../src/config/mapSceneRegistry'" },
  }]})
  const server = http.createServer((req,res)=>{
    if(req.url==='/') return res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'"}).end('<!doctype html><body></body>')
    if(req.url==='/scene.mjs') return res.writeHead(200,{'Content-Type':'application/javascript'}).end(output.find(c=>c.isEntry).code)
    if(req.url.startsWith('/scene/')) return serveTrenchAsset(req,res,path.join(root,'public/scene'),req.url.slice(7))
    res.writeHead(404).end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const win = new BrowserWindow({show:false, webPreferences:{sandbox:true,backgroundThrottling:false}})
  win.webContents.on('console-message', ({message:msg}) => {
    const preview = /^PREVIEW ([a-z]+) (.+)$/.exec(msg)
    if (preview) fs.writeFileSync(path.join(temp,preview[1]+'.jpg'),Buffer.from(preview[2],'base64'))
    else console.log(msg)
  })
  win.webContents.on('render-process-gone',(_e,reason)=>{console.error(reason);app.exit(1)})
  const ids = process.argv.slice(2).filter(s=>/^[a-z]+$/.test(s))
  await win.loadURL('http://127.0.0.1:'+server.address().port)
  await win.webContents.executeJavaScript('('+renderCatalog.toString()+')('+JSON.stringify(ids)+','+process.argv.includes('--details')+')')
  server.close()
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
