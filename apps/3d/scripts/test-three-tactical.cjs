/* Interaction regressions for the actual Three.js tactical adapter. The tiny
 * canvas substitute supplies text-drawing calls only; these tests do not claim
 * to validate WebGL pixels or layout. Run: node scripts/test-three-tactical.cjs */
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const { pathToFileURL } = require('node:url')

const ROOT = path.resolve(__dirname, '..')
const EMPTY = JSON.stringify({ type: 'FeatureCollection', features: [] })
const fc = (features) => JSON.stringify({ type: 'FeatureCollection', features })
const noop = () => {}
const listeners = new Map()
class Canvas {
  width = 1
  height = 1
  getContext() {
    return new Proxy({ measureText: (text) => ({ width: String(text).length * 12 }) }, {
      get(target, key) { return key in target ? target[key] : noop },
      set(target, key, value) { target[key] = value; return true },
    })
  }
}
globalThis.window = {
  addEventListener(type, callback) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(callback) },
  removeEventListener(type, callback) { listeners.get(type)?.delete(callback) },
  confirm: () => true,
  prompt: () => '观察点',
}
globalThis.document = { createElement: (name) => name === 'canvas' ? new Canvas() : {}, activeElement: null }
globalThis.HTMLCanvasElement = Canvas
globalThis.Image = class { complete = false; naturalWidth = 0; src = ''; onload = null }

async function main() {
  const { build } = await import('rolldown')
  const THREE = await import('three')
  const output = path.join(ROOT, 'tmp', 'tests-three-tactical', 'runtime.mjs')
  await fs.mkdir(path.dirname(output), { recursive: true })
  const source = (filename) => JSON.stringify(path.join(ROOT, filename).replaceAll('\\', '/'))
  await build({
    input: 'three-tactical-test-entry',
    external: (id) => id === 'three' || id.startsWith('three/'),
    plugins: [{
      name: 'three-tactical-regression-entry',
      resolveId(id) { if (id === 'three-tactical-test-entry') return '\0three-tactical-test-entry' },
      load(id) {
        if (id !== '\0three-tactical-test-entry') return
        return `export { ThreeTacticalLayer } from ${source('src/three/ThreeTacticalLayer.ts')};
export { MAP_BY_ID } from ${source('src/config/maps.ts')};
export { TRENCH_STAGES } from ${source('src/config/pointsStages.ts')};
export { buildDefaultOperators, operatorClassOf } from ${source('src/config/operators.ts')};
export { RenderScheduler } from ${source('src/three/RenderScheduler.ts')};`
      },
    }],
    output: { file: output, format: 'esm' },
    logLevel: 'silent',
  })
  const { ThreeTacticalLayer, MAP_BY_ID, TRENCH_STAGES, buildDefaultOperators, operatorClassOf, RenderScheduler } = await import(pathToFileURL(output).href + `?test=${Date.now()}`)
  let count = 0
  const test = (name, run) => {
    run()
    count++
    process.stdout.write(`PASS ${name}\n`)
  }

  function harness(overrides = {}, options = {}) {
    const calls = [], selections = []
    const battleContext = { tickets: { attack: null, defense: null }, matchTimeSeconds: null, objectiveStates: {}, objectiveCountdowns: {}, mapEvents: [] }
    const operators = buildDefaultOperators('attack')
    const wargame = { enabled: true, round: 1, showConnections: true, showFireLines: true, showRouteLabels: true, notesMarkdown: '', stageNotes: {}, noteImages: {}, connectMode: false, teamRoles: {}, battleContext, usedVehicleRefreshRuleIds: { attack: [], defense: [] } }
    const state = {
      vehicles: { attack: [], defense: [] }, buildings: { attack: [], defense: [] }, drawings: { attack: EMPTY, defense: EMPTY }, operators: { attack: operators, defense: [] }, connections: { attack: [], defense: [] }, teams: { attack: [], defense: [] }, routes: { attack: [], defense: [] }, fieldSupports: { attack: [], defense: [] }, skillActions: [], wargame,
    }
    let props = {
      config: MAP_BY_ID.trench, mobileLayout: false, modeData: null, propsOverride: [], modeStageId: null, view: 'attack', tool: 'pan', state,
      stages: TRENCH_STAGES, capturedStageIndex: 0, selectedPoint: null,
      layers: { props: false, points: false, pointsLabels: false, pointAnnotations: false, pointsCapture: false, pointsFrontline: false, spawns: false, spawnAnnotations: false, zones: false, vehicleRefresh: false }, propVis: {},
      draw: { color: '#3daee9', weight: 4, dash: 'solid', arrowStyle: 'triangle', arrowSize: 12, curve: 'straight', curveAmount: 35, fillColor: '#3daee9', fillEnabled: false, eraserSize: 12, eraserMode: 'shape' },
      leftOpen: false, rightOpen: false, legendOpen: false, deleteSelectedTick: 0, clearDrawTick: 0,
      buildings: [], operators, connections: [], wargame, pendingConnect: null, operatorPosRef: { current: {} }, teams: [], teamPosRef: { current: {} }, routes: [], fieldSupports: [], battleContext, usedVehicleRefreshRuleIds: [], skillActionDraft: null,
      ...overrides,
    }
const callbacks = ['onToggleLegend', 'onCommitDraw', 'onCommitSelectionMove', 'onDeleteSelCount', 'onMapReady', 'onMoveVehicle', 'onRotateVehicle', 'onToggleVehicleFireLine', 'onDeleteVehicle', 'onLocateVehicleRefreshSource', 'onToggleVehicleSide', 'onChangeVehicleTeam', 'onMoveBuilding', 'onRotateBuilding', 'onToggleBuildingFireLine', 'onToggleBuildingSide', 'onChangeBuildingTeam', 'onDeleteBuilding', 'onDrawSaved', 'onSelectPoint', 'onObjectiveStateChange', 'onCloseDetail', 'onSpawnSelect', 'onTool', 'onDeleteVehicles', 'onDeleteOperators', 'onMoveOperator', 'onRotateOperator', 'onToggleOperatorFireLine', 'onClearOperatorDeploy', 'onConnectClick', 'onRemoveConnection', 'onCancelConnect', 'onOperatorChange', 'onOperatorStatusChange', 'onOperatorSkillUse', 'onOperatorTacticalItemUse', 'onPlaceSkillAction', 'onCancelSkillAction', 'onSelectSkillTarget', 'onDeleteSkillAction', 'onUpdateSkillActionGeometry', 'onOperatorRename', 'onMoveTeamMarker', 'onRotateTeamMarker', 'onToggleTeamFireLine', 'onChangeTeamMarkerTeam', 'onDeleteTeamMarker', 'onDeleteTeamMarkers', 'onMoveFieldSupport', 'onDeleteFieldSupport', 'onDeployVehicleRefresh', 'onRestoreVehicleRefresh', 'onLocateVehicleRefresh', 'onCreateRoute', 'onUpdateRoute', 'onDeleteRoute']
    for (const name of callbacks) props[name] = (...args) => {
      calls.push({ name, args })
      const drawing = name === 'onCommitDraw' ? args[1] : name === 'onCommitSelectionMove' ? args[0].drawing?.after : undefined
      if (drawing !== undefined) props.state = { ...props.state, drawings: { ...props.state.drawings, [props.view]: drawing } }
    }
    const scene = new THREE.Scene()
    const layer = new ThreeTacticalLayer({ scene, toWorld: options.toWorld ?? ((lat, lng, lift = 0) => new THREE.Vector3(lng * 4.6875, lift, -lat * 4.6875)), invalidate: noop, onSelection: (selection) => selections.push(selection), ...options })
    layer.update(props)
    return {
      layer, scene, calls, selections,
      get props() { return props },
      get selection() { return selections.at(-1) },
      named(name) { return calls.filter((entry) => entry.name === name) },
      set(next) { props = { ...props, ...next }; layer.update(props) },
      drawings(features) { props = { ...props, state: { ...props.state, drawings: { ...props.state.drawings, attack: fc(features) } } }; layer.update(props) },
      dispose() { layer.dispose() },
    }
  }
  const line = (properties = {}, a = [40, -12], b = [60, -12]) => ({ type: 'Feature', properties: { type: 'line', uid: 'drawing-a', color: '#89cdef', weight: 3, ...properties }, geometry: { type: 'LineString', coordinates: [a, b] } })
  const drawingHit = (latlng = [-12, 50]) => ({ type: 'drawing', id: 'drawing-a', title: '线条', latlng })
  const action = (h, label) => { const item = h.selection?.actions.find((a) => a.label === label); assert.ok(item, `selection action ${label} exists`); item.run() }

  test('line drawing uses native GeoJSON [lng,lat], commits once and preserves the other view', () => {
    const h = harness({ tool: 'line' })
    const otherView = fc([line({ uid: 'other-view' })]); h.props.state.drawings.defense = otherView
    assert.equal(h.layer.pointerDown([-20, 34], null), true)
    h.layer.pointerMove([-22, 36]); h.layer.pointerMove([-24, 39])
    assert.equal(h.named('onCommitDraw').length, 0)
    h.layer.pointerUp([-24, 39])
    assert.equal(h.named('onCommitDraw').length, 1)
    const [before, after] = h.named('onCommitDraw')[0].args, feature = JSON.parse(after).features[0]
    assert.equal(before, EMPTY)
    assert.equal(feature.properties.type, 'line')
    assert.deepEqual(feature.geometry, { type: 'LineString', coordinates: [[34, -20], [39, -24]] })
    assert.equal(typeof feature.properties.uid, 'string')
    assert.equal(h.props.state.drawings.defense, otherView)
    h.dispose()
  })

  test('rectangle, circle, defense and text retain the 2D editor feature schema', () => {
    for (const tool of ['rect', 'circle', 'defense']) {
      const h = harness({ tool })
      h.layer.pointerDown([-20, 30], null); h.layer.pointerMove([-12, 40]); h.layer.pointerUp([-12, 40])
      const features = JSON.parse(h.named('onCommitDraw')[0].args[1]).features
      assert.ok(features.length)
      assert.equal(features[0].properties.type, tool)
      if (tool === 'rect') { assert.equal(features[0].geometry.type, 'Polygon'); assert.deepEqual(features[0].geometry.coordinates[0][0], features[0].geometry.coordinates[0].at(-1)) }
      if (tool === 'circle') { assert.deepEqual(features[0].geometry.coordinates, [35, -16]); assert.equal(features[0].properties.radius, 4); assert.equal(features[0].properties.radiusY, 4) }
      if (tool === 'defense') { assert.equal(features[0].geometry.type, 'Polygon'); assert.ok(Array.isArray(features[0].properties.defensePath)); assert.ok(features.every((f) => f.properties.group === features[0].properties.group)) }
      h.dispose()
    }
    const h = harness({ tool: 'text' }); h.layer.click([-14, 45], null)
    const text = JSON.parse(h.named('onCommitDraw')[0].args[1]).features[0]
    assert.equal(text.properties.text, '观察点'); assert.equal(text.properties.type, 'text'); assert.deepEqual(text.geometry, { type: 'Point', coordinates: [45, -14] })
    h.dispose()
  })

  test('locked drawings cannot be dragged, deleted or erased', () => {
    const h = harness(); h.drawings([line({ locked: true })]); const before = h.props.state.drawings.attack
    h.layer.click([-12, 50], drawingHit())
    assert.equal(h.layer.pointerDown([-12, 50], drawingHit()), false)
    h.layer.deleteSelection()
    assert.equal(h.props.state.drawings.attack, before)
    assert.equal(h.named('onCommitDraw').length, 0)
    h.set({ tool: 'eraser' }); h.layer.pointerDown([-12, 50], drawingHit()); h.layer.pointerUp([-12, 50])
    assert.equal(h.props.state.drawings.attack, before)
    assert.equal(h.named('onCommitDraw').length, 0)
    h.dispose()
  })

  test('dragging a drawing produces one state/history commit at release', () => {
    const h = harness(); h.drawings([line()]); const hit = drawingHit()
    h.layer.pointerDown([-12, 50], hit); h.layer.pointerMove([-10, 53]); h.layer.pointerMove([-9, 57])
    assert.equal(h.named('onCommitSelectionMove').length, 0)
    h.layer.pointerUp([-7, 59])
    assert.equal(h.named('onCommitSelectionMove').length, 1)
    assert.deepEqual(JSON.parse(h.props.state.drawings.attack).features[0].geometry.coordinates, [[49, -7], [69, -7]])
    h.dispose()
  })

  test('lasso moves a drawing and all selected piece types through one edit callback', () => {
    const h = harness({ tool: 'lasso' })
    h.drawings([line()])
    const soldier = { ...h.props.operators[0], lat: -11, lng: 45 }
    const tank = { uid: 'tank', name: '主战坦克', side: 'attack', lat: -10, lng: 46 }
    const team = { uid: 'team', name: 'A队', side: 'attack', lat: -9, lng: 47 }
    const gun = { uid: 'gun', name: '固定机枪', kind: 'fixed-machine-gun', side: 'attack', lat: -8, lng: 48 }
    h.set({
      operators: [soldier], teams: [team], buildings: [gun],
      state: { ...h.props.state, vehicles: { ...h.props.state.vehicles, attack: [tank] } },
    })
    h.layer.pointerDown([-20, 30], null)
    for (const corner of [[-20, 70], [0, 70], [0, 30], [-20, 30]]) h.layer.pointerMove(corner)
    h.layer.pointerUp([-20, 30])
    const before = h.props.state.drawings.attack
    h.layer.pointerDown([-12, 50], drawingHit())
    h.layer.pointerMove([-10, 52])
    assert.equal(h.named('onCommitSelectionMove').length, 0)
    h.layer.pointerUp([-9, 54])
    const moves = h.named('onCommitSelectionMove')
    assert.equal(moves.length, 1)
    const [move] = moves[0].args
    assert.equal(move.drawing.before, before)
    assert.deepEqual(JSON.parse(move.drawing.after).features[0].geometry.coordinates, [[44, -9], [64, -9]])
    assert.deepEqual(move.positions, {
      vehicle: { tank: [-7, 50] }, operator: { [soldier.uid]: [-8, 49] },
      team: { team: [-6, 51] }, building: { gun: [-5, 52] },
    })
    assert.equal(h.named('onCommitDraw').length, 0)
    assert.equal(h.named('onMoveBuilding').length, 0)
    h.dispose()
  })

  test('local erasing cuts a stroke into two surviving segments in a single commit', () => {
    const h = harness({ tool: 'eraser' }); h.set({ draw: { ...h.props.draw, eraserMode: 'stroke', eraserSize: 12 } })
    h.drawings([line({}, [10, -5], [30, -5])])
    h.layer.pointerDown([-5, 20], drawingHit([-5, 20])); h.layer.pointerMove([-5, 20.3])
    assert.equal(h.named('onCommitDraw').length, 0)
    h.layer.pointerUp([-5, 20.3])
    assert.equal(h.named('onCommitDraw').length, 1)
    const fragments = JSON.parse(h.props.state.drawings.attack).features
    assert.equal(fragments.length, 2)
    assert.ok(fragments.every((f) => f.geometry.type === 'LineString' && f.geometry.coordinates.length > 1))
    assert.ok(fragments[0].geometry.coordinates.at(-1)[0] < 19.5)
    assert.ok(fragments[1].geometry.coordinates[0][0] > 20.8)
    assert.deepEqual(fragments[0].geometry.coordinates[0], [10, -5])
    assert.deepEqual(fragments[1].geometry.coordinates.at(-1), [30, -5])
    h.dispose()
  })

  test('route creation keeps operator anchor and [lat,lng] waypoint format', () => {
    const h = harness(), operator = { ...h.props.operators[0], lat: -16, lng: 29 }
    h.set({ operators: [operator] })
    const hit = { type: 'operator', id: operator.uid, title: operator.name, latlng: [-16, 29] }
    h.layer.click([-16, 29], hit); action(h, '规划路线')
    assert.equal(h.layer.hasDraft, true)
    h.layer.click([-10, 40], null); h.layer.click([-4, 48], null); h.layer.finishRoute()
    const route = h.named('onCreateRoute')[0].args[0]
    assert.equal(route.anchorMode, 'operator'); assert.equal(route.anchorOperatorUid, operator.uid)
    assert.deepEqual(route.operatorIds, [operator.uid]); assert.deepEqual(route.waypoints, [[-16, 29], [-10, 40], [-4, 48]])
    assert.equal(h.layer.hasDraft, false)
    h.dispose()
  })

  test('dragging the first route vertex moves its anchor via the business callback', () => {
    const h = harness(), operator = { ...h.props.operators[0], lat: -16, lng: 29 }
    const route = { uid: 'route-test', side: 'attack', team: 'A', teamMarkerUid: '', anchorMode: 'operator', anchorOperatorUid: operator.uid, name: '前进', orderType: 'move', status: 'planned', color: '#67b6e9', lineStyle: 'solid', opacity: .92, waypoints: [[-16, 29], [-10, 40]], operatorIds: [operator.uid], vehicleIds: [], createdAt: 1 }
    h.set({ operators: [operator], routes: [route] })
    const hit = { type: 'route-vertex', id: route.uid, title: route.name, index: 0, latlng: [-16, 29] }
    assert.equal(h.layer.pointerDown([-16, 29], hit), true)
    h.layer.pointerMove([-12, 36]); h.layer.pointerUp([-12, 36])
    assert.deepEqual(h.named('onMoveOperator').map((c) => c.args), [[operator.uid, -12, 36]])
    assert.equal(h.named('onUpdateRoute').length, 0, 'do not detach a route by only moving its first coordinate')
    h.dispose()
  })

  test('refresh reprojects existing markers after terrain arrival without a state edit', () => {
    let terrainHeight = 0
    const h = harness({}, { toWorld: (lat, lng, lift = 0) => new THREE.Vector3(lng * 4.6875, terrainHeight + lift, -lat * 4.6875) })
    const operator = { ...h.props.operators[0], lat: -16, lng: 29 }
    h.set({ operators: [operator] })
    const marker = () => h.layer.group.children.find((object) => object.isSprite && object.userData.hit?.id === operator.uid)
    assert.equal(marker().position.y, 3.5)
    terrainHeight = 71
    h.layer.refresh()
    assert.equal(marker().position.y, 74.5)
    assert.equal(h.named('onCommitDraw').length, 0)
    h.dispose()
  })

  test('measurement reports raw elevation and metric distance despite exaggerated geometry', () => {
    const heightAt = (lat, lng) => 10 + lat * 2 + lng * .5
    const h = harness({ tool: 'measure' }, { heightAt, toWorld: (lat, lng, lift = 0) => new THREE.Vector3(lng * 4.6875, heightAt(lat, lng) * 3 + lift, -lat * 4.6875) })
    h.layer.click([0, 0], null); h.layer.click([3, 4], null)
    assert.match(h.selection.title, /23\.4/)
    assert.match(h.selection.detail, /高差 \+8\.0 米/)
    assert.doesNotMatch(h.selection.detail, /24\.0/)
    assert.equal(h.named('onCommitDraw').length, 0)
    h.dispose()
  })

  test('inactive 3D adapter yields keyboard ownership to the flat editor', () => {
    const h = harness(); h.drawings([line()]); h.layer.click([-12, 50], drawingHit()); h.layer.setActive(false)
    const selectionNotifications = h.named('onDeleteSelCount').length
    h.layer.setActive(false)
    assert.equal(h.named('onDeleteSelCount').length, selectionNotifications, 'repeated inactive updates must not clear the flat editor selection')
    for (const callback of listeners.get('keydown') ?? []) callback({ key: 'Delete', target: null, preventDefault() { assert.fail('inactive layer must not consume Delete') } })
    assert.equal(h.named('onCommitDraw').length, 0)
    h.dispose()
  })

  test('official point, spawn, prop, building and profession icons match 2D assets', () => {
    const h = harness()
    const operator = { ...h.props.operators[0], lat: -16, lng: 29 }
    h.set({ operators: [operator], buildings: [{ uid: 'gun', kind: 'fixed-machine-gun', name: '固定机枪', lat: -20, lng: 40, side: 'attack', rotation: 0 }], propsOverride: [{ name: '固定防空炮', icon: 'q_gdaap', lat: -10, lng: 20, stage: 'S1' }], layers: { ...h.props.layers, points: true, pointsLabels: true, pointAnnotations: true, spawns: true, props: true } })
    const markers = h.layer.group.children.filter(object => object.isSprite)
    assert.equal(markers.find(object => object.userData.hit?.id === operator.uid).userData.iconUrl, operatorClassOf(operator.cls).iconUrl)
    assert.equal(markers.find(object => object.userData.hit?.id === 'gun').userData.iconUrl, '/icons/map-props/q_gdjq.png')
    assert.equal(markers.find(object => object.userData.hit?.type === 'prop').userData.iconUrl, '/icons/map-props/q_gdaap.png')
    const objectives = markers.filter(object => object.userData.hit?.type === 'point')
    assert.equal(objectives.length, TRENCH_STAGES[0].points.length)
    assert.equal(objectives[0].userData.iconUrl, `/icons/map-props/${TRENCH_STAGES[0].points[0].icon}.png`)
    for (const marker of markers) if (marker.userData.iconUrl) assert.ok(require('node:fs').existsSync(path.join(ROOT, 'public', marker.userData.iconUrl)), marker.userData.iconUrl)
    const pawn = markers.find(object => object.userData.hit?.id === operator.uid)
    assert.equal(pawn.userData.color, '#01ff84')
    h.set({ view: 'defense' })
    assert.equal(h.layer.group.children.find(object => object.userData.hit?.id === operator.uid).userData.color, '#e0453a')
    h.dispose()
  })

  test('render scheduler coalesces control changes and stops completely when idle', () => {
    let id = 0, enabled = true, frames = 0, moving = true
    const pending = new Map(), continuousFrames = []
    const scheduler = new RenderScheduler(continuous => { continuousFrames.push(continuous); frames++; if (moving) scheduler.invalidate(); return moving }, () => enabled, callback => { pending.set(++id, callback); return id }, key => pending.delete(key))
    for (let i = 0; i < 100; i++) scheduler.invalidate()
    assert.equal(pending.size, 1)
    for (let i = 0; i < 10; i++) { const [key, callback] = pending.entries().next().value; pending.delete(key); callback(0); assert.equal(pending.size, 1) }
    moving = false
    const [key, callback] = pending.entries().next().value; pending.delete(key); callback(0)
    assert.equal(pending.size, 0)
    assert.equal(frames, 11)
    assert.deepEqual(continuousFrames, [false, ...Array(10).fill(true)], 'reentrant motion still reports continuous frames to adaptive quality')
    enabled = false; scheduler.invalidate(); assert.equal(pending.size, 0)
    enabled = true; scheduler.invalidate(); scheduler.dispose(); assert.equal(pending.size, 0)
  })

  test('default animation frame calls preserve the native browser receiver', () => {
    const originalRequest = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame
    let canceled = false
    globalThis.requestAnimationFrame = function () { assert.equal(this, globalThis); return 41 }
    globalThis.cancelAnimationFrame = function (id) { assert.equal(this, globalThis); assert.equal(id, 41); canceled = true }
    try {
      const scheduler = new RenderScheduler(() => false, () => true)
      scheduler.invalidate(); scheduler.dispose(); assert.equal(canceled, true)
    } finally { globalThis.requestAnimationFrame = originalRequest; globalThis.cancelAnimationFrame = originalCancel }
  })

  assert.equal(listeners.get('keydown')?.size ?? 0, 0, 'all adapters release global keyboard listeners on disposal')
  process.stdout.write(`\n${count} tactical interaction regressions passed.\n`)
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
