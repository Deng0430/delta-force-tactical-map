const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const api = createConfigLoader()('src/utils/modeConfigStorage.ts')
const { withFlashpointStageFour } = createConfigLoader()('src/config/flashpointStageFour.ts')
const old = createConfigLoader(undefined, {
  // v74 never had the post-event phase. Do not feed newer defaults into the v82 merge.
  '../config/flashpointStageFour': { withFlashpointStageFour: m => m },
  '../config/mobileClient': { withMobileClient: m => m, mobileClientIds: [] },
  '../config/phoneUpdate': { withPhoneUpdate: m => m, phoneMapIds: [] },
})('src/utils/modeConfigStorage.ts')
const previous = globalThis.localStorage
globalThis.localStorage = { getItem: () => null }
test.after(() => {
  if (previous === undefined) delete globalThis.localStorage
  else globalThis.localStorage = previous
})
const clean = x => JSON.parse(JSON.stringify(x, (k, v) => k === 'updatedAt' ? undefined : v))
const fresh = api.normalizeModeConfigStore(api.loadModeConfigStore())
const legacy = () => ({ ...clean(old.loadModeConfigStore()), version: 74 })
const targets = ['ember', 'fault', 'colosseum']
test('v74 stock storage receives both mobile modes exactly once; PC and other maps are isolated', () => {
  const prior = legacy()
  const priorNormalized = old.normalizeModeConfigStore(prior)
  const next = api.normalizeModeConfigStore(prior)
  assert.equal(next.version, 84)
  for (const profile of next.profiles) {
    const original = priorNormalized.profiles.find(p => p.id === profile.id)
    const factory = fresh.profiles.find(p => p.id === profile.id)
    assert.deepEqual(clean(profile.platformMaps.pc), clean(factory.platformMaps.pc))
    const pc = original.platformMaps.pc
    assert.deepEqual(clean(profile.platformMaps.pc), clean({ ...pc, flashpoint: withFlashpointStageFour(pc.flashpoint) }))
    for (const [id, map] of Object.entries(profile.platformMaps.mobile)) {
      assert.deepEqual(clean(map), clean(factory.platformMaps.mobile[id]), profile.id + '/' + id)
      if (![...targets, 'ascent', 'trench', 'brokentrack', 'flashpoint'].includes(id)) assert.deepEqual(clean(map), clean(original.platformMaps.mobile[id]))
    }
  }
  assert.deepEqual(clean(api.normalizeModeConfigStore(next)), clean(next))
})
test('mobile runtime uses stage-specific refresh rules, verified positions and paired ropes', () => {
  for (const profile of fresh.profiles) {
    const winner = profile.id === 'winner-takes-all'
    for (const id of [...targets, 'brokentrack']) {
      const { map, issues } = api.buildRuntimeModeData(profile, 'mobile', id)
      assert.deepEqual(issues, [])
      const cards = Object.values(map.deploy).flatMap(stage => [...stage.attack, ...stage.defense])
      assert.ok(cards.every(c => c.deployPositions.length === c.num && c.clientSpawner.platform === 'mobile'))
      const stages = map.stages.flatMap(s => [...s.attackVehicles, ...s.defenseVehicles])
      assert.equal(stages.length, map.vehicleRefreshRules.length)
      const lines = new Map()
      for (const { zipline: zip } of map.props) if (zip) {
        if (!lines.has(zip.lineId)) lines.set(zip.lineId, [])
        lines.get(zip.lineId).push(zip.endpoint)
      }
      assert.equal(lines.size, { ember: 1, fault: 20, colosseum: 26, brokentrack: 11 }[id])
      for (const endpoints of lines.values()) assert.deepEqual(endpoints.sort(), ['green', 'red'])
      const values = map.vehicleRefreshRules.map(rule => rule.trigger.value)
      if (id === 'ember') {
        assert.equal(map.vehicleRefreshPoints.length, 3)
        assert.deepEqual(values, winner ? [100, 130, 120] : [80, 230, 200])
        assert.equal(map.stages[3].points[0].name, '据点C2')
      }
      if (id === 'fault') {
        assert.ok(values.includes(winner ? 145 : 200))
        assert.ok(values.includes('S3开启后120秒'))
      }
      if (id === 'colosseum') {
        assert.deepEqual(values, winner ? [160, 145] : [250, 250])
        assert.equal(map.stages[3].points.length, 3)
        assert.ok(cards.every(c => winner ? c.deployCount === 3 : c.deployCountKnown === false))
      }
    }
  }
})
test('migration preserves custom coordinates, notes, linked edits, deletions and custom modes', () => {
  const store = legacy()
  const profile = store.profiles.find(p => p.id === 'winner-takes-all')
  const map = profile.platformMaps.mobile.ember
  map.vehicleRefreshPoints[0].lat -= 1
  map.vehicleRefreshRules.pop()
  map.spawns.find(s => s.deployVehicles.length).deployVehicles = []
  map.notes = '用户备注'
  map.objectives[0].lng += 1
  store.profiles.push({ ...structuredClone(profile), id: 'custom' })
  const next = api.normalizeModeConfigStore(store)
  const migrated = next.profiles.find(p => p.id === profile.id).platformMaps.mobile.ember
  assert.equal(migrated.vehicleRefreshPoints[0].lat, map.vehicleRefreshPoints[0].lat)
  assert.equal(migrated.vehicleRefreshRules.length, 2)
  assert.equal(migrated.spawns.flatMap(s => s.deployVehicles).length, 2)
  assert.match(migrated.notes, /用户备注/)
  assert.equal(migrated.objectives[0].lng, map.objectives[0].lng)
  assert.equal(next.profiles.find(p => p.id === 'custom').platformMaps.mobile.ember.notes, '用户备注')
})
