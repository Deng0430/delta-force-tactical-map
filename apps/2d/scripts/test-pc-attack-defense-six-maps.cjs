const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const load = createConfigLoader()
const api = load('src/utils/modeConfigStorage.ts')
const spawnAreas = load('src/config/infantrySpawnAreas.ts')
const skyport = load('src/config/skyportPcAttackDefenseData.json')
const previousEmber = load('src/config/pcOrdinaryAttackDefenseData.json').maps.ember.map
const json = (input) => JSON.parse(JSON.stringify(input, (key, value) => key === 'updatedAt' ? undefined : value))
const profile = (store, id = 'attack-defense') => store.profiles.find((item) => item.id === id)
const fresh = () => api.loadModeConfigStore()
const oldStorage = globalThis.localStorage
globalThis.localStorage = { getItem: () => null }
test.after(() => { if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage })

function previousStore() {
  const store = fresh()
  store.version = 72
  Object.assign(profile(store).platformMaps.pc, { skyport: structuredClone(skyport.previousMap), ember: structuredClone(previousEmber) })
  return store
}

test('PC attack/defense factory, editor reset, runtime and single-map export stay on the same six-map baseline', () => {
  const store = fresh(), pc = profile(store)
  for (const [id, stages, zones, points, spawns, props, deployed, refresh] of [
    ['ascent', 5, 22, 7, 17, 73, 20, 5], ['flashpoint', 4, 19, 7, 15, 48, 17, 0],
    ['skyport', 4, 17, 7, 19, 76, 14, 3], ['ember', 4, 18, 6, 18, 27, 3, 3],
    ['trench', 5, 22, 7, 16, 32, 6, 6], ['stormeye', 5, 22, 7, 26, 52, 35, 8],
  ]) {
    const baseline = pc.platformMaps.pc[id]
    const reset = api.createAttackDefenseModeMap(id, 'pc')
    assert.notEqual(reset.vehicleRefreshRules, baseline.vehicleRefreshRules)
    assert.deepEqual(json(reset), json(baseline), id)
    assert.deepEqual([reset.stages.length, reset.zones.length, reset.objectives.length, reset.spawns.length,
      reset.props.length, reset.spawns.flatMap((spawn) => spawn.deployVehicles).length, reset.vehicleRefreshRules.length],
    [stages, zones, points, spawns, props, deployed, refresh], id)
    const runtime = api.buildRuntimeModeData(pc, 'pc', id)
    assert.deepEqual(runtime.issues, [], id)
    const exported = api.buildOfficialModeData(pc, 'pc', id)
    assert.deepEqual(Object.keys(exported.maps), [id])
    assert.deepEqual(exported.maps[id], runtime.map)
    const imported = api.importModeConfigData(store, json(exported), 'mobile')
    assert.equal(imported.gameDataPlatform, 'pc')
    assert.deepEqual(json(api.buildOfficialModeData(profile(imported.store), 'pc', id)), json(exported), id)
    assert.deepEqual(json(api.createAttackDefenseModeMap(id, 'mobile')), json(pc.platformMaps.mobile[id]), id)
  }
})

test('Skyport MapID165 binds the corrected hubs, vehicle generation XY, and independent infantry data', () => {
  assert.equal(skyport.source.mapId, 165)
  const store = fresh(), mode = profile(store)
  const data = api.buildRuntimeModeData(mode, 'pc', 'skyport').map
  assert.deepEqual(data.stages[0].attackSpawns, [[-126.50834, 172.38576], [-167.306875, 194.66318]])
  const tank = data.deploy.S1.defense.find((item) => item.icon === 'qxtk')
  assert.equal(tank.spawnUid, 'spawn_ad_pc_skyport_s1_defense_13rneug')
  assert.equal(tank.cooldownKnown, false)
  const update = Object.values(data.deploy).flatMap((stage) => [...stage.attack, ...stage.defense])
  assert.equal(update.flatMap((card) => card.deployPositions ?? []).length, 18)
  for (const card of update) {
    assert.ok(card.deployPositions.length, card.name)
    assert.equal(card.deployCountKnown, false, card.name)
    if (card.clientSpawner) assert.equal(card.clientSpawner.mapId, 165)
  }
  for (const id of ['S2', 'S3']) {
    const boat = data.deploy[id].attack.find((item) => item.icon === 'ucb9597')
    assert.equal(boat.clientSpawner.vehicleId, 1201003)
    assert.ok(!data.deploy[id].attack.some((item) => item.icon === 'cfz'))
  }
  for (const stage of data.stages) for (const spawn of stage.spawns) {
    const verified = spawnAreas.infantrySpawnAreasForBase('skyport', 'pc', 'attack-defense', stage.id, spawn)
    assert.ok(verified, spawn.uid)
    assert.equal(spawnAreas.infantrySpawnAreasForBase('skyport', 'mobile', 'attack-defense', stage.id, spawn), null)
    if (stage.id === 'S1' && spawn.side === 'attack') assert.match(verified.sourceHubActor, /^S1_Attack_Hub_/)
  }
  const winner = api.buildRuntimeModeData(profile(store, 'winner-takes-all'), 'pc', 'skyport').map
  assert.deepEqual(winner.stages[0].attackSpawns, data.stages[0].attackSpawns)
  assert.notEqual(winner.stages[0].attackSpawns[0], data.stages[0].attackSpawns[0])
  assert.equal(winner.deploy.S1.attack[0].clientSpawner.mapId, 616)
  assert.equal(data.deploy.S1.attack[0].clientSpawner.mapId, 165)
  assert.ok(!data.vehicleRefreshRules.some(r => r.vehicle.icon === 'cfz'))
})

test('v73 patches pristine v72 only in PC ordinary Ember and Skyport, then runs no further changes', () => {
  const old = previousStore()
  old.profiles.push({ ...structuredClone(profile(old)), id: 'custom-data' })
  const before = json(old)
  const next = api.normalizeModeConfigStore(old)
  const unchanged = api.normalizeModeConfigStore({ ...old, version: 73 })
  const stock = api.normalizeModeConfigStore(fresh())
  assert.equal(next.version, 84)
  assert.deepEqual(json(old), before)
  assert.deepEqual(json(profile(next, 'winner-takes-all')), json(profile(unchanged, 'winner-takes-all')))
  assert.deepEqual(json(profile(next, 'custom-data')), json(profile(unchanged, 'custom-data')))
  assert.deepEqual(json(profile(next).platformMaps.mobile), json(profile(unchanged).platformMaps.mobile))
  assert.deepEqual(json(profile(next).platformMaps.pc), json(profile(stock).platformMaps.pc))
  assert.deepEqual(json(api.normalizeModeConfigStore(next)), json(next))
})

test('v73 preserves edited and deleted deployment cards, markers and custom props', () => {
  const old = previousStore(), { skyport: map, ember } = profile(old).platformMaps.pc
  const [boatEdit, boatDelete] = skyport.evidence.vehicleIconMigrations
  const { previousSpawnUid, spawnUid } = skyport.evidence.relinkedVehicles[0]
  const base = (data, uid) => data.spawns.find((spawn) => spawn.uid === uid)
  base(map, boatEdit.spawnUid).deployVehicles.find((v) => v.icon === 'cfz').cd = 777
  const oldBoatDelete = base(map, boatDelete.spawnUid)
  oldBoatDelete.deployVehicles = oldBoatDelete.deployVehicles.filter((v) => v.icon !== 'cfz')
  base(map, previousSpawnUid).deployVehicles[0].cd = 888
  map.spawns[0].lat = -123
  map.spawns[0].name = '保留自定义入口'
  map.vehicleRefreshRules[0].note = '保留刷新备注'
  ember.props.push({ ...structuredClone(ember.props[0]), uid: 'manual-prop', lat: -99 })

  const saved = api.normalizeModeConfigStore(old)
  const result = profile(saved).platformMaps.pc.skyport
  assert.equal(base(result, boatEdit.spawnUid).deployVehicles.find((v) => v.icon === 'ucb9597').cd, 777)
  assert.ok(!base(result, boatEdit.spawnUid).deployVehicles.some((v) => v.icon === 'cfz'))
  assert.ok(!base(result, boatDelete.spawnUid).deployVehicles.some((v) => ['cfz', 'ucb9597'].includes(v.icon)))
  assert.ok(!base(result, previousSpawnUid).deployVehicles.some((v) => v.icon === 'qxtk'))
  assert.equal(base(result, spawnUid).deployVehicles.find((v) => v.icon === 'qxtk').cd, 888)
  assert.equal(result.spawns[0].lat, -123)
  assert.equal(result.spawns[0].name, '保留自定义入口')
  assert.equal(result.vehicleRefreshRules[0].note, '保留刷新备注')
  const props = profile(saved).platformMaps.pc.ember.props
  assert.ok(props.some((p) => p.uid === 'manual-prop'))
  const web = props.filter((p) => ['sync_ember_prop-0', 'sync_ember_prop-1', 'sync_ember_prop-2', 'sync_ember_prop-3',
    'sync_ember_prop-7', 'sync_ember_prop-8', 'sync_ember_prop-9'].includes(p.uid))
  assert.equal(web.length, 7)
  assert.ok(web.every((p) => p.verification === 'draft' && p.icon === 'q_gddyx'))
  const atCurrent = profile(saved).platformMaps.pc.ember
  atCurrent.props = atCurrent.props.filter((p) => p.uid !== web[0].uid)
  assert.ok(!profile(api.normalizeModeConfigStore(saved)).platformMaps.pc.ember.props.some((p) => p.uid === web[0].uid))
})

test('v73 does not duplicate an untouched legacy boat when the user already added the right type', () => {
  const old = previousStore(), { skyport: map } = profile(old).platformMaps.pc
  const { spawnUid, previousIcon, icon } = skyport.evidence.vehicleIconMigrations[0]
  const template = skyport.map.spawns.find((s) => s.uid === spawnUid).deployVehicles.find((v) => v.icon === icon)
  map.spawns.find((s) => s.uid === spawnUid).deployVehicles.push({ ...structuredClone(template), cd: 999 })
  const saved = profile(api.normalizeModeConfigStore(old)).platformMaps.pc.skyport
  const cards = saved.spawns.find((s) => s.uid === spawnUid).deployVehicles
  assert.ok(!cards.some((v) => v.icon === previousIcon))
  assert.deepEqual(cards.filter((v) => v.icon === icon).map((v) => v.cd), [999])
})
