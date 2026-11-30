import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const appRoot = path.join(root, 'apps/2d')
const require = createRequire(path.join(appRoot, 'package.json'))
const load = require('./scripts/lib/load-config-module.cjs').createConfigLoader(appRoot, { leaflet: {} })
const { parseDeployPositions, bindZipline, unbindZipline, ziplinePeers, compileRefreshRule, createZipline,
  moveEditorMapProp, removableMapPropIds } = load('../../packages/core/src/mode-map-authoring.ts')
const { vehicleDeployPosition } = load('src/utils/vehicleDeployPositions.ts')
const { buildMapPropZiplineDisplay, normalizeZiplineEndpoint } = load('src/utils/mapZiplines.ts')
const { evaluateVehicleRefreshRule } = load('src/utils/vehicleRefreshRuntime.ts')

test('deployment text preserves slot order and keeps blank/invalid values distinct from zero', () => {
  const positions = parseDeployPositions('-120.510, 81.250\n\n0，-11.01\n-50 90')
  assert.deepEqual(positions, { ok: true, value: [[-120.51, 81.25], [0, -11.01], [-50, 90]] })
  assert.deepEqual(vehicleDeployPosition({ deployPositions: positions.value }, [50, 25], 1), [0, -11.01])
  assert.deepEqual(vehicleDeployPosition({ deployPositions: positions.value }, [50, 25], 3), [57.2, 25])
  assert.deepEqual(parseDeployPositions(' \n '), { ok: true, value: [] })
  for (const raw of ['3,', '1,2,3', 'Infinity 2', '0x3 5', '-120.510, 81.250\n2,错']) {
    assert.equal(parseDeployPositions(raw).ok, false, raw)
  }
})

const endpoint = (uid, stageId, lng, verification = 'draft') =>
  ({ uid, stageId, lng, lat: -35, verification, name: '滑索', icon: 'q_hs' })

test('zipline pairing applies the same id/orientation to same-stage editable peers, is reversible, and reaches the real renderer', () => {
  const a = endpoint('a', 'S1', 12)
  const b = endpoint('b', 'S1', 25)
  const unrelated = endpoint('c', 'S2', 40)
  const original = [a, b, unrelated]
  assert.deepEqual(ziplinePeers(original, a), [b])
  assert.equal(bindZipline(original, 'a', 'c', 'span', '0', '1', 'line1').ok, false)
  assert.equal(bindZipline(original, 'a', 'b', 'span', '', '1', 'line1').ok, true)
  assert.equal(bindZipline(original, 'a', 'b', 'span', 'bad', '', 'line1').ok, false)
  assert.equal(bindZipline(original, 'a', 'b', 'vertical', '', '1', 'line1').ok, false)
  const paired = bindZipline(original, 'a', 'b', 'span', '0', '-1.5', 'line1')
  assert.equal(paired.ok, true)
  assert.equal(a.zipline, undefined)
  assert.equal(paired.value[2], unrelated)
  assert.deepEqual(paired.value.slice(0, 2).map((prop) => prop.zipline), [
    { lineId: 'line1', orientation: 'span', endpoint: 'green', elevationMeters: 0 },
    { lineId: 'line1', orientation: 'span', endpoint: 'red', elevationMeters: -1.5 },
  ])
  assert.deepEqual(buildMapPropZiplineDisplay(paired.value).connections.map((line) => line.latlngs),
    [[[-35, 12], [-35, 25]]])
  const converted = bindZipline(paired.value, 'b', 'a', 'vertical', '-9', '0', 'irrelevant')
  assert.equal(converted.ok, true)
  assert.equal(converted.value[1].zipline.endpoint, 'red')
  assert.equal(converted.value[0].zipline.lineId, 'line1')
  assert.equal(buildMapPropZiplineDisplay(converted.value).markers.includes(converted.value[0]), false)
  const locked = [paired.value[0], { ...paired.value[1], verification: 'confirmed' }, unrelated]
  assert.equal(unbindZipline(locked, 'a').ok, false)
  assert.equal(bindZipline(locked, 'a', 'b', 'vertical', '0', '1', 'line1').ok, false)
  const unbound = unbindZipline(paired.value, 'b')
  assert.equal(unbound.ok, true)
  assert.deepEqual(unbound.value.map((prop) => prop.zipline), [undefined, undefined, undefined])
  assert.equal(unbound.value[2], unrelated)
})

test('inclined tools mark two distinct map coordinates without inventing elevations', () => {
  const start = [-12, 10], end = [-24, 17]
  const placed = createZipline({ orientation: 'span', start, end }, 'S2', 'span-line', ['span-a', 'span-b'])
  assert.equal(placed.ok, true)
  assert.deepEqual(placed.value.map(p => p.stageId), ['S2', 'S2'])
  for (const {zipline} of placed.value) {
    assert.equal('elevationMeters' in zipline, false)
    assert.deepEqual(normalizeZiplineEndpoint(zipline), zipline)
  }
  assert.deepEqual(buildMapPropZiplineDisplay(placed.value).connections[0].latlngs, [start, end])
  const moved = moveEditorMapProp(placed.value, 'span-a', [-14, 11])
  assert.deepEqual(buildMapPropZiplineDisplay(moved).connections[0].latlngs, [[-14, 11], end])
  assert.equal(createZipline({ orientation: 'span', start, end: start }, 'S2', 'invalid', ['a', 'b']).ok, false)
})

test('vertical tools keep one visible marker, two same-location elevations, and atomic movement/deletion', () => {
  const placed = createZipline({ orientation: 'vertical', anchor: [-12, 10], lower: -3, upper: 15 }, 'S2', 'vertical-line', ['bottom', 'top'])
  assert.equal(placed.ok, true)
  assert.equal(placed.value[0].lat, placed.value[1].lat)
  assert.equal(placed.value[0].lng, placed.value[1].lng)
  assert.equal(buildMapPropZiplineDisplay(placed.value).markers.length, 1)
  assert.equal(buildMapPropZiplineDisplay(placed.value).connections.length, 0)
  const moved = moveEditorMapProp(placed.value, 'bottom', [-14, 11])
  assert.deepEqual(moved.map(({lat, lng, zipline}) => [lat, lng, zipline.elevationMeters]), [[-14, 11, -3], [-14, 11, 15]])
  assert.deepEqual(removableMapPropIds(moved, new Set(['bottom'])), new Set(['bottom', 'top']))
  const locked = [moved[0], { ...moved[1], verification: 'confirmed' }]
  assert.equal(moveEditorMapProp(locked, 'bottom', [-2, 6]), locked)
  assert.equal(removableMapPropIds(locked, new Set(['bottom'])).size, 0)
  assert.equal(createZipline({ orientation: 'vertical', anchor: [0,0], lower: 2, upper: 2 }, 'S2', 'invalid', ['a','b']).ok, false)
})

for (const app of ['2d', '3d']) {
  test(`${app} keeps both zipline types in reload, official export and single map import`, () => {
    const loadApp = require('./scripts/lib/load-config-module.cjs').createConfigLoader(
      path.join(root, 'apps', app), { leaflet: {} })
    const api = loadApp('src/utils/modeConfigStorage.ts')
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
    let store
    try { store = api.loadModeConfigStore() } finally {
      if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
      else delete globalThis.localStorage
    }
    const profile = store.profiles.find(p => p.id === 'attack-defense')
    const span = createZipline({ orientation: 'span', start: [-12, 10], end: [-24, 17] }, 'S1', 'test-span', ['za','zb'])
    const vertical = createZipline({ orientation: 'vertical', anchor: [-30, 18], lower: 1, upper: 20 }, 'S1', 'test-vertical', ['zc','zd'])
    profile.platformMaps.pc.ascent.props.push(...span.value, ...vertical.value)
    const selectTest = (props) => props.filter(p => p.zipline?.lineId.startsWith('test-'))
    const normalized = api.normalizeModeConfigStore(JSON.parse(JSON.stringify(store)))
    const pc = normalized.profiles.find(p => p.id === profile.id).platformMaps.pc
    assert.deepEqual(selectTest(pc.ascent.props), [...span.value, ...vertical.value])
    const exported = api.buildOfficialModeData(profile, 'pc', 'ascent')
    const imported = api.importModeConfigData(store, JSON.parse(JSON.stringify(exported)), 'mobile')
    const runtime = api.buildRuntimeModeData(imported.store.profiles.find(p => p.id === profile.id), 'pc', 'ascent')
    assert.deepEqual(selectTest(runtime.map.props), selectTest(exported.maps.ascent.props))
  })
}

const stages = [
  { id: 'S1', points: ['据点A1'] },
  { id: 'S2', points: ['据点B', '据点C2'] },
  { id: 'S3', points: ['据点C2'] },
]
const input = {
  objective: 'S2', side: 'attack', action: 'refresh', quantity: '2', note: '',
  trigger: { type: 'match-time', value: '18:00' },
}
const battleContext = { tickets: { attack: 0 }, matchTimeSeconds: 1200, objectiveCountdowns: {}, objectiveStates: {}, mapEvents: [] }
const runtimeStages = stages.map((stage) => ({ ...stage, points: stage.points.map(name => ({ name })) }))

test('typed refresh editing values are compatible with actual stage and condition evaluation', () => {
  const compiled = compileRefreshRule(input, stages)
  assert.equal(compiled.ok, true)
  assert.equal(compiled.value.quantity, 2)
  assert.equal(evaluateVehicleRefreshRule(compiled.value, battleContext, { currentStageIndex: 0, stages: runtimeStages }).eligible, false)
  assert.equal(evaluateVehicleRefreshRule(compiled.value, battleContext, { currentStageIndex: 1, stages: runtimeStages }).eligible, true)
  const zero = compileRefreshRule({ ...input, objective: 'A', trigger: { type: 'tickets', value: '0' } }, stages)
  assert.equal(zero.ok, true)
  assert.deepEqual(zero.value.trigger, { type: 'tickets', value: 0 })
  assert.equal(compileRefreshRule({ ...input, side: 'defense', trigger: { type: 'tickets', value: '1' } }, stages).ok, false)
  assert.equal(compileRefreshRule({ ...input, trigger: { type: 'match-time', value: '3:61' } }, stages).ok, false)
  assert.equal(compileRefreshRule({ ...input, trigger: { type: 'map-event', value: '100兵力' } }, stages).ok, false)
  assert.equal(compileRefreshRule({ ...input, objective: 'C2', trigger: { type: 'objective-countdown', value: '3' } }, stages).ok, false)
  assert.equal(compileRefreshRule({ ...input, trigger: { type: 'objective-countdown', value: '3' } }, stages).ok, false)
  assert.equal(compileRefreshRule({ ...input, objective: 'B', trigger: { type: 'objective-countdown', value: '3' } }, stages).ok, true)
  assert.equal(compileRefreshRule({ ...input, trigger: { type: 'objective-captured', value: 'C2' } }, stages).ok, true)
})

test('other changes do not reinterpret legacy condition text or old future format values', () => {
  const trigger = { type: 'objective-captured', value: '旧表格「占领C点」 ' }
  const original = { ...input, objective: '旧点位', quantity: 1.5, trigger }
  const compiled = compileRefreshRule({ ...original, quantity: '1.5', note: '新备注' }, stages, original)
  assert.equal(compiled.ok, true)
  assert.equal(compiled.value.trigger, trigger)
  assert.equal(compiled.value.objective, '旧点位')
  assert.equal(compiled.value.quantity, 1.5)
  assert.equal(compiled.value.note, '新备注')
})
