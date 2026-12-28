// Run with Electron. Real Leaflet DOM + production projection, in a small
// hidden window without loading the game assets or creating a WebGL context.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'trench-overlay-check-')))

async function measure() {
  const { THREE, TacticalOrbitControls, LeafletThreeProjection, TacticalCameraKeys } = await import('/projection.mjs')
  const L = window.L, overlay = document.getElementById('map'), canvas = document.getElementById('canvas')
  const point = [-128, 128], metersPerMapUnit = 4.6875
  // At the native 2D zoom, these bounds fit inside the viewport, so Leaflet
  // would recenter the map on moveend even when the 3D target is in bounds.
  const bounds = L.latLngBounds([[-168, 88], [-88, 168]])
  const map = L.map(overlay, { crs: L.CRS.Simple, rotate: true, zoomControl: false, attributionControl: false }).setView(point, 2).setMaxBounds(bounds)
  map.setBearing(20)
  const nativeResize = map.invalidateSize, nativePanInsideBounds = map.panInsideBounds, nativePanInside = map.panInside, pane = map.getPane('mapPane')
  const marker = L.marker(point, { draggable: true, icon: L.divIcon({ className: 'probe-icon', iconSize: [12, 12], iconAnchor: [6, 6] }) }).addTo(map)
  const pin = L.circleMarker(point, { radius: 4 }).addTo(map)
  const edge = L.polygon([point, [-128, 131], [-131, 130], [-131, 128]], {
    className: 'demo-map-activity', noClip: true, smoothFactor: 0, interactive: false,
  }).addTo(map)
  const support = L.circle(point, { radius: 15 / metersPerMapUnit, className: 'field-support-damage-range damage-range-15',
    interactive: false, fill: true, fillOpacity: .12, color: '#ef4b46' }).addTo(map)
  const originalRangeUpdate = support._updatePath
  if (!support.getElement().getAttribute('d').includes('a')) throw new Error('Native 2D range should be an SVG arc')
  const camera = new THREE.PerspectiveCamera(43, 1, 1, 8000)
  const controls = new TacticalOrbitControls(camera, canvas), target = controls.target
  let height = 0, bearing = 0
  const terrain = {
    metersPerMapUnit, exaggeration: 1, displayRevision: 0, root: new THREE.Group(),
    toWorld: (lat, lng) => {
      const x = (lng - 128) * metersPerMapUnit
      return new THREE.Vector3(x, height + .15 * x, (-lat - 128) * metersPerMapUnit)
    },
    toLatLng: v => [-v.z / metersPerMapUnit - 128, v.x / metersPerMapUnit + 128],
    raycastSurface: ray => ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(
      new THREE.Vector3(-.15, 1, 0).normalize(), new THREE.Vector3(0, height, 0)), new THREE.Vector3()),
  }
  camera.position.set(0, 180, 240); camera.lookAt(target)
  const projection = new LeafletThreeProjection(map, {
    camera, terrain, target, bearing: () => bearing, setBearing() {}, zoom() {}, invalidate() {}, invalidateViewport() {},
    focus(lat, lng) {
      const next = terrain.toWorld(lat, lng)
      camera.position.add(next.clone().sub(target)); target.copy(next); controls.update()
    },
    isPolygon: layer => layer instanceof L.Polygon,
  })
  overlay.classList.add('three-projected-map')
  const results = []
  const checkFrame = (name, dpr) => {
    const rect = canvas.getBoundingClientRect(), container = overlay.getBoundingClientRect()
    canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr)
    camera.aspect = rect.width / rect.height; camera.updateProjectionMatrix()
    projection.update({
      width: rect.width, height: rect.height, left: container.left, top: container.top,
      offsetX: rect.left - container.left, offsetY: rect.top - container.top,
    })
    const ref = terrain.toWorld(...point).project(camera)
    const screen = { x: rect.left + (ref.x + 1) * rect.width / 2, y: rect.top + (1 - ref.y) * rect.height / 2 }
    const box = marker.getElement().getBoundingClientRect()
    const pixels = element => {
      const match = /^M\s*([-\d.e+]+)[, ]+\s*([-\d.e+]+)/i.exec(element.getAttribute('d'))
      if (!match) throw new Error('Expected a visible SVG path: ' + element.getAttribute('d'))
      return new DOMPoint(+match[1], +match[2]).matrixTransform(element.getScreenCTM())
    }
    const boundary = pixels(edge.getElement())
    const dot = pixels(pin.getElement()); dot.x += 4 // Leaflet draws a circle starting at its leftmost point.
    const back = projection.pick([screen.x - container.left, screen.y - container.top])
    const range = support.getElement(), rangeCenter = support.getLatLng()
    const refRange = terrain.toWorld(rangeCenter.lat, rangeCenter.lng + support.getRadius()).project(camera)
    const rangePoint = pixels(range)
    if (!range.getAttribute('d').includes('L') || !range.getAttribute('d').endsWith('z') || range.getAttribute('fill-opacity') !== '0.12') {
      throw new Error('3D range should use a closed terrain path and retain its original fill')
    }
    const errors = {
      marker: Math.hypot(box.x + box.width / 2 - screen.x, box.y + box.height / 2 - screen.y),
      boundary: Math.hypot(boundary.x - screen.x, boundary.y - screen.y),
      point: Math.hypot(dot.x - screen.x, dot.y - screen.y),
      supportRange: Math.hypot(rangePoint.x - rect.left - (refRange.x + 1) * rect.width / 2,
        rangePoint.y - rect.top - (1 - refRange.y) * rect.height / 2),
      meters: back ? terrain.toWorld(back.lat, back.lng).distanceTo(terrain.toWorld(...point)) : Infinity,
    }
    if (errors.marker > 1 || errors.boundary > 1 || errors.point > 1 || errors.supportRange > .02 || errors.meters > .0001 || L.DomUtil.getPosition(pane).distanceTo(L.point(0, 0)) > 0) {
      throw new Error(name + ': ' + JSON.stringify(errors) + ', pane position: ' + L.DomUtil.getPosition(pane))
    }
    results.push({ name, ...errors })
  }
  checkFrame('overview', 1)
  camera.position.set(10, 18, 24); camera.lookAt(target); bearing = 22.6
  checkFrame('zoomed and rotated', 1)
  document.getElementById('workspace').style.width = '840px'
  document.getElementById('workspace').style.height = '520px'
  map.invalidateSize({ animate: false, pan: true })
  checkFrame('resized at DPR 2', 2)
  height = .4; terrain.displayRevision++
  checkFrame('ground LOD change without camera movement', 2)
  support.setLatLng([-127, 128.5]).setRadius(12 / metersPerMapUnit)
  checkFrame('support moved and radius changed', 2)

  const keyboard = new TacticalCameraKeys(camera, controls, () => canvas.clientHeight, () => height, () => true, () => {})
  const initial = target.clone()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
  const startedAt = performance.now()
  for (const elapsed of [16, 32, 48]) {
    keyboard.update(startedAt + elapsed); controls.update(); projection.update()
  }
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW' }))
  const stoppedTarget = target.clone(), stoppedPosition = camera.position.clone()
  if (stoppedTarget.distanceTo(initial) < 1 || !bounds.contains(map.getCenter())) throw new Error('Expected a WASD pan inside the map bounds')
  let moveEnds = 0
  map.on('moveend', () => moveEnds++)
  await new Promise(resolve => setTimeout(resolve, 150))
  keyboard.update(performance.now()); projection.update()
  const assertStopped = (after) => {
    if (target.distanceTo(stoppedTarget) > 1e-7 || camera.position.distanceTo(stoppedPosition) > 1e-7) {
      throw new Error(`3D camera snapped after ${after}: ${stoppedTarget.toArray()} -> ${target.toArray()}`)
    }
  }
  if (moveEnds !== 1) throw new Error('The projected view should still notify Leaflet layers when movement ends')
  assertStopped('W release and moveend')
  map.setMaxBounds(bounds)
  assertStopped('reapplying the 2D bounds while in 3D')

  const direction = camera.getWorldDirection(new THREE.Vector3()), zoom = map.getZoom()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
  keyboard.update(performance.now() + 32); controls.update(); projection.update()
  window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space' }))
  if (camera.position.y <= stoppedPosition.y || Math.hypot(camera.position.x - stoppedPosition.x, camera.position.z - stoppedPosition.z) > 1e-7 ||
      camera.getWorldDirection(new THREE.Vector3()).distanceTo(direction) > 1e-7 || map.getZoom() >= zoom) {
    throw new Error('Raising the tactical camera must preserve its direction and still update map scale')
  }
  const distance = camera.position.distanceTo(target)
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))
  if (camera.position.distanceTo(target) >= distance) throw new Error('OrbitControls zoom did not work after the camera was raised')

  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
  controls.enableDamping = true; controls.dampingFactor = .12
  const choosePivot = event => controls.preparePointerOrbit(event,projection)
  canvas.addEventListener('pointerdown', choosePivot, true)
  const rect = canvas.getBoundingClientRect(), x = Math.round(rect.left + rect.width * .69), y = Math.round(rect.top + rect.height * .59)
  // Native input, unlike nested dispatchEvent calls, can run microtasks
  // between the capture listener and OrbitControls' pointerdown listener.
  overlay.style.pointerEvents = 'none'
  const native = []
  for (const [modifier,roof] of [['shift',false],['control',false],['shift',true]]) {
    target.set(0,0,0); camera.position.set(20,100,115); controls.update(); projection.update()
    const ground = projection.pickWorldAtClient(x,y)
    if (roof) {
      const model = new THREE.InstancedMesh(new THREE.BoxGeometry(30,12,30),new THREE.MeshBasicMaterial(),1)
      const center = ground.clone().lerp(camera.position,.25)
      model.setMatrixAt(0,new THREE.Matrix4().makeTranslation(center.x,center.y-6,center.z))
      const hidden = model.clone()
      hidden.visible=false;hidden.position.y=5
      terrain.root.add(hidden,model);terrain.root.updateMatrixWorld()
      const top = projection.pickWorldAtClient(x,y)
      if (top.distanceTo(center)>.001) throw Error('Orbit missed the visible roof or picked a hidden object')
      const base = projection.pick([x-overlay.getBoundingClientRect().left,y-overlay.getBoundingClientRect().top])
      if (terrain.toWorld(base.lat,base.lng).distanceTo(ground)>.001) throw Error('Drawing did not stay on the ground')
    }
    const anchor = projection.pickWorldAtClient(x,y), before = camera.position.clone()
    let maxError = 0, moves = 0
    const sample = () => {
      camera.updateMatrixWorld()
      const p = anchor.clone().project(camera)
      maxError = Math.max(maxError,Math.hypot(rect.left+(p.x+1)*rect.width/2-x,rect.top+(1-p.y)*rect.height/2-y))
    }
    const during = e => { if (e.isTrusted && e.buttons===1) { moves++;sample() } }
    await new Promise(resolve=>{
      canvas.addEventListener('pointermove',during)
      canvas.addEventListener('pointerup',()=>setTimeout(resolve,0),{once:true})
      console.log('ORBIT '+JSON.stringify({modifier,x,y}))
    })
    canvas.removeEventListener('pointermove',during)
    for (let i=0;i<120;i++) { controls.update(); sample() }
    if (!moves || camera.position.distanceTo(before)<1) throw Error('Missing native '+modifier+' rotation')
    native.push({modifier,roof,maxError})
    terrain.root.clear()
  }
  if (native.some(test=>test.maxError>.25)) throw Error('Native orbit drift (CSS px): '+JSON.stringify(native))
  results.push(...native)
  // Additional synthetic gestures don't own native pointer capture.
  canvas.setPointerCapture = () => {}
  canvas.releasePointerCapture = () => {}
  const pointer = (type, dx, dy, button = 0, ctrlKey = true) => canvas.dispatchEvent(new PointerEvent(type, {
    pointerId: 1, pointerType: 'mouse', isPrimary: true, button, buttons: type === 'pointerup' ? 0 : button === 2 ? 2 : 1,
    clientX: x + dx, clientY: y + dy, ctrlKey, bubbles: true, cancelable: true,
  }))
  for (const eye of [[20, 100, 115], [0, 160, .01]]) {
    camera.position.copy(target).add(new THREE.Vector3(...eye)); controls.update(); projection.update()
    const anchor = projection.pickWorldAtClient(x, y)
    if (!anchor || anchor.distanceTo(target) < 1) throw new Error('Expected an off-center ground pivot')
    const startEye = camera.position.clone(), startTarget = target.clone()
    const assertAnchored = () => {
      camera.updateMatrixWorld()
      const ndc = anchor.clone().project(camera)
      const error = Math.hypot(rect.left + (ndc.x + 1) * rect.width / 2 - x, rect.top + (1 - ndc.y) * rect.height / 2 - y)
      if (error > .25) throw new Error('The picked ground point drifted by ' + error + 'px')
    }
    pointer('pointerdown', 0, 0)
    if (!target.equals(startTarget) || !camera.position.equals(startEye)) throw new Error('Ctrl press recentered the camera before any drag')
    pointer('pointermove', 48, -18); assertAnchored()
    pointer('pointermove', 83, -24); assertAnchored()
    pointer('pointerup', 83, -24)
    for (let i = 0; i < 80; i++) { controls.update(); assertAnchored() }
    if (camera.position.distanceTo(startEye) < 1 || target.distanceTo(startTarget) < 1) throw new Error('No orbit: '+JSON.stringify({eye,eyeDelta:camera.position.distanceTo(startEye),targetDelta:target.distanceTo(startTarget),native}))
  }
  const beforeRightDrag = target.clone(), rightEye = camera.position.clone()
  pointer('pointerdown', 0, 0, 2, false)
  pointer('pointermove', 60, -12, 2, false)
  pointer('pointerup', 60, -12, 2, false)
  for (let i = 0; i < 80; i++) controls.update()
  if (target.distanceTo(beforeRightDrag) > 1e-7 || camera.position.distanceTo(rightEye) < 1) throw new Error('Ordinary right-drag no longer orbits its own target')
  const raycast = terrain.raycastSurface, beforeMiss = target.clone(), eyeBeforeMiss = camera.position.clone()
  terrain.raycastSurface = () => null
  pointer('pointerdown', 0, 0)
  terrain.raycastSurface = raycast
  pointer('pointermove', -35, 0); pointer('pointerup', -35, 0)
  for (let i = 0; i < 80; i++) controls.update()
  if (target.distanceTo(beforeMiss) > 1e-7 || camera.position.distanceTo(eyeBeforeMiss) < 1) throw new Error('A miss should fall back to a regular orbit')
  canvas.removeEventListener('pointerdown', choosePivot, true)

  // The marker is visible in the tilted camera but far outside the native
  // flat pixel bounds. Mousedown focuses it before Leaflet emits dragstart.
  const remote = L.latLng(-43, 24)
  target.copy(terrain.toWorld(remote.lat,remote.lng))
  camera.position.copy(target).add(new THREE.Vector3(120,100,15)); camera.lookAt(target)
  projection.update()
  marker.setLatLng(remote)
  if (map.getPixelBounds().contains(map.project(remote))) throw Error('Focus fixture is inside flat bounds')
  const eye = camera.position.clone(), focus = target.clone()
  marker.getElement().dispatchEvent(new FocusEvent('focus'))
  if (!camera.position.equals(eye) || !target.equals(focus)) {
    throw Error('Focusing a visible draggable marker moved the 3D camera')
  }
  marker.setLatLng(point)

  // At this scale the viewport dwarfs the bounds. The handoff must not
  // snap the camera to an integer zoom or force a valid focus to map center.
  target.copy(terrain.toWorld(-135,141))
  camera.position.copy(target).add(new THREE.Vector3(0,460,360)); camera.lookAt(target)
  projection.update()
  const transferredZoom = map.getZoom(), originalSnap = map.options.zoomSnap
  keyboard.dispose(); controls.dispose()
  projection.dispose()
  if (!map.getCenter().equals([-135,141],1e-6) || Math.abs(map.getZoom()-transferredZoom)>1e-7 ||
      map.options.zoomSnap !== originalSnap) throw new Error('Wide-view center, fractional zoom or 2D zoom policy lost')
  if (map.invalidateSize !== nativeResize || map.panInside !== nativePanInside || map.panInsideBounds !== nativePanInsideBounds || !map.options.maxBounds.equals(bounds) ||
      !map.dragging.enabled() || !map._rotate) throw new Error('2D behavior was not restored')
  if (support._updatePath !== originalRangeUpdate || !support.getElement().getAttribute('d').includes('a')) throw new Error('Native 2D range was not restored')
  map.remove()
  return results
}

let server
const timeout = setTimeout(() => { console.error('Overlay browser check timed out'); app.exit(1) }, 30000)
app.whenReady().then(async () => {
  const { rolldown } = await import('rolldown')
  const id = path.join(root, 'src/three/overlay-test-entry.ts')
  const build = await rolldown({ input: id, cwd: root, platform: 'browser', plugins: [{
    name: 'overlay-test-entry', resolveId: source => source === id ? id : null,
    load: source => source === id ? `export * as THREE from 'three';
      export { TacticalOrbitControls } from './TacticalOrbitControls.ts';
      export { LeafletThreeProjection } from './LeafletThreeProjection.ts';
      export { TacticalCameraKeys } from './TacticalCameraKeys.ts';` : null,
  }] })
  const { output } = await build.generate({ format: 'esm' })
  await build.close()
  const routes = new Map([
    ['/', ['text/html', '<style>body{margin:0}#workspace{position:absolute;left:25px;top:18px;width:720px;height:440px}#map{position:absolute;inset:0}#canvas{position:absolute;inset:7px 12px 9px 5px;width:calc(100% - 17px);height:calc(100% - 16px)}</style><link rel="stylesheet" href="/leaflet.css"><link rel="stylesheet" href="/three.css"><script src="/leaflet.js"></script><script src="/rotate.js"></script><div id="workspace"><canvas id="canvas"></canvas><div id="map"></div></div>']],
    ['/projection.mjs', ['text/javascript', output[0].code]],
    ['/leaflet.css', ['text/css', fs.readFileSync(path.join(root, 'node_modules/leaflet/dist/leaflet.css'))]],
    ['/three.css', ['text/css', fs.readFileSync(path.join(root, 'src/styles/three.css'))]],
    ['/leaflet.js', ['text/javascript', fs.readFileSync(path.join(root, 'node_modules/leaflet/dist/leaflet.js'))]],
    ['/rotate.js', ['text/javascript', fs.readFileSync(path.join(root, 'node_modules/leaflet-rotate/dist/leaflet-rotate.js'))]],
  ])
  server = http.createServer((request, response) => {
    const route = routes.get(request.url)
    if (!route) { response.statusCode = 404; response.end(); return }
    response.setHeader('Content-Type', route[0]); response.end(route[1])
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const window = new BrowserWindow({ show: false, width: 930, height: 600, webPreferences: {
    offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true,
  } })
  await window.loadURL('http://127.0.0.1:' + server.address().port)
  window.webContents.on('console-message',({message})=>{
    if (!message.startsWith('ORBIT ')) return
    const {modifier,x,y} = JSON.parse(message.slice(6))
    const send=(type,dx,dy)=>window.webContents.sendInputEvent({type,x:x+dx,y:y+dy,button:'left',clickCount:1,
      modifiers:type==='mouseMove'?[modifier,'leftButtonDown']:[modifier]})
    send('mouseDown',0,0)
    send('mouseMove',42,-18)
    send('mouseMove',83,-24)
    send('mouseUp',83,-24)
  })
  const results = await window.webContents.executeJavaScript('(' + measure.toString() + ')()')
  console.log('PASS native Leaflet alignment (errors in CSS px, except meters):', JSON.stringify(results))
  console.log('PASS focusing a visible marker outside the previous flat bounds keeps the oblique 3D camera fixed')
  console.log('PASS WASD release keeps the 3D camera in place through Leaflet moveend and bounds updates')
  console.log('PASS 3D returns an off-center wide view and fractional scale to native 2D, preserving bounds and gesture policy')
  console.log('PASS camera elevation keeps the camera heading/angle and normal zoom/scale behavior')
  console.log('PASS native Shift/Ctrl drags anchor the off-center terrain point through drag and damping; right-drag keeps the regular focus')
  clearTimeout(timeout); window.destroy(); server.close(); app.exit(0)
}).catch(error => { console.error(error); clearTimeout(timeout); server?.close(); app.exit(1) })
