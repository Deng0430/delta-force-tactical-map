const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const load = createConfigLoader()
const api = load('src/utils/modeConfigStorage.ts')
const { stagesForPlatform, propsForPlatform, deployForPlatform } = load('src/config/gameDataPlatform.ts')
const priorStorage = globalThis.localStorage
globalThis.localStorage = { getItem: () => null }
test.after(() => {
  if (priorStorage === undefined) delete globalThis.localStorage
  else globalThis.localStorage = priorStorage
})

const profile = (store, id) => store.profiles.find(mode => mode.id === id)
const derail = (store, id, platform) => profile(store, id).platformMaps[platform].brokentrack
const comparable = value => JSON.parse(JSON.stringify(value, (key, entry) => key === 'updatedAt' ? undefined : entry))
const platforms = ['pc', 'mobile']
const modes = ['attack-defense', 'winner-takes-all']

function legacyStore() {
  let result = api.loadModeConfigStore()
  for (const platform of platforms) {
    profile(result, 'attack-defense').platformMaps[platform].brokentrack =
      api.syncModeMapFromAttackDefense('brokentrack', stagesForPlatform(platform).brokentrack,
        propsForPlatform(platform), deployForPlatform(platform))
    const official = load('src/config/' + (platform === 'pc' ? 'winnerTakesAllOfficial' : 'mobileWinnerTakesAllOfficial') + '.json')
    result = api.importModeConfigData(result, { ...official, gameDataPlatform: platform,
      maps: { brokentrack: official.maps.brokentrack } }).store
  }
  return { ...result, version: 73 }
}

test('Derail loads its mode- and platform-specific geometry, deployments and ticket rules', () => {
  const store = api.normalizeModeConfigStore(api.loadModeConfigStore())
  for (const [mode, platform, mapId, thresholds] of [
    ['attack-defense', 'pc', 111, [280, 250, 250, 220, 190]],
    ['attack-defense', 'mobile', 111, [230, 200, 200, 170, 140]],
    ['winner-takes-all', 'pc', 606, [135, 80, 115, 115, 95]],
    ['winner-takes-all', 'mobile', 606, [135, 80, 115, 115, 95]],
  ]) {
    const { map, issues } = api.buildRuntimeModeData(profile(store, mode), platform, 'brokentrack')
    assert.deepEqual(issues, [])
    assert.deepEqual(map.stages.map(stage => stage.points.length), [1, 1, 2, 2])
    assert.equal(derail(store, mode, platform).zones.length, 18)
    assert.equal(map.stages.flatMap(stage => stage.spawns).length, 19)
    assert.notDeepEqual(map.stages[3].attackBaseZone, map.stages[3].defenseBaseZone)
    assert.deepEqual(map.vehicleRefreshRules.map(rule => rule.trigger.value), thresholds)
    assert.deepEqual(map.stages.map(stage => stage.attackVehicles.length), [2, 1, 1, 1])
    const cards = Object.values(map.deploy).flatMap(stage => [...stage.attack, ...stage.defense])
    assert.equal(cards.length, 18)
    assert.equal(cards.flatMap(card => card.deployPositions).length, 28)
    assert.ok(cards.every(card => card.clientSpawner.mapId === mapId && card.clientSpawner.platform === platform
      && card.clientSpawner.positionStatus === platform + '-level-verified'))
    assert.equal(cards.find(card => card.icon === 'm1a4zztk').cd, mode === 'attack-defense' ? 120 : 150)
    const s1Tank = map.deploy.S1.attack.find(card => card.icon === 'm1a4zztk')
    assert.equal(s1Tank.deployCount, mode === 'attack-defense' ? 1 : 3)
    assert.equal(s1Tank.deployCountKnown === false, mode === 'attack-defense')

    const [orv, aav] = map.vehicleRefreshRules
    assert.notEqual(orv.refreshPointUid, aav.refreshPointUid)
    assert.equal(aav.clientSpawner.vehicleId, 1101006)
    assert.equal(aav.clientSpawner.conditionKeys[0], 0)
    const point = map.vehicleRefreshPoints.find(point => point.uid === aav.refreshPointUid)
    assert.ok(Math.abs(point.lat + 179.51223936) < 1e-7)
    assert.ok(Math.abs(point.lng - 230.09362523) < 1e-7)
    assert.equal(new Set(map.props.flatMap(prop => prop.zipline ? [prop.zipline.lineId] : [])).size, 11)
  }
})

test('an untouched prior save migrates to the same runtime data as a fresh install', () => {
  const stock = api.normalizeModeConfigStore(api.loadModeConfigStore())
  const next = api.normalizeModeConfigStore(legacyStore())
  assert.equal(next.version, 74)
  for (const mode of modes) for (const platform of platforms) {
    assert.deepEqual(comparable(derail(next, mode, platform)), comparable(derail(stock, mode, platform)))
  }
})

test('migration keeps custom coordinates, rules, notes and deleted deployment cards', () => {
  const old = legacyStore()
  const map = derail(old, 'winner-takes-all', 'pc')
  const [orv, aav, deleted] = map.vehicleRefreshRules
  const point = map.vehicleRefreshPoints.find(point => point.uid === orv.refreshPointUid)
  point.lat += 1
  aav.note = '我的备注'
  map.vehicleRefreshRules = map.vehicleRefreshRules.filter(rule => rule.uid !== deleted.uid)
  const firstSpawn = map.spawns[0]
  const removedIcon = firstSpawn.deployVehicles[0].icon
  firstSpawn.deployVehicles.shift()
  const next = api.normalizeModeConfigStore(old)
  const result = derail(next, 'winner-takes-all', 'pc')
  assert.deepEqual(result.vehicleRefreshPoints.find(value => value.uid === point.uid), point)
  assert.ok(result.vehicleRefreshRules.slice(0, 2).every(rule => rule.refreshPointUid === point.uid))
  assert.equal(result.vehicleRefreshRules.find(rule => rule.uid === aav.uid).note, '我的备注')
  assert.ok(!result.vehicleRefreshRules.some(rule => rule.uid === deleted.uid))
  assert.ok(!result.spawns[0].deployVehicles.some(card => card.icon === removedIcon))
  assert.deepEqual(comparable(api.normalizeModeConfigStore(next)), comparable(next))
  assert.deepEqual(api.validateModeMapConfig('brokentrack', result), [])
})
