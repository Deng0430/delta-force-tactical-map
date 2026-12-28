const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const root = path.resolve(__dirname, '..')
const load = createConfigLoader(root)
const previousStorage = globalThis.localStorage
const storage = new Map()
let writes = 0
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); writes++ } }
test.after(() => { if (previousStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previousStorage })
const { loadModeConfigStore, normalizeModeConfigStore, buildRuntimeModeData, buildOfficialModeData,
  importModeConfigData, syncModeMapFromAttackDefense, MODE_CONFIG_STORAGE_KEY } = load('src/utils/modeConfigStorage.ts')
const { evaluateVehicleRefreshRule } = load('src/utils/vehicleRefreshRuntime.ts')
const legacy = load('src/config/skyportOfficial.json')
const snapshot = load('src/config/skyportPcHotfixData.json')
const { deploymentCountLabel } = load('src/utils/deployVehicleCounts.ts')
const { SKYPORT_PC_STAGE_FOUR_NOTE } = load('src/config/skyportPcHotfix.ts')
const clone = (value) => JSON.parse(JSON.stringify(value))
const profile = (store, id) => store.profiles.find((p) => p.id === id)
const map = (store, id = 'attack-defense', platform = 'pc') => profile(store, id).platformMaps[platform].skyport
const fresh = () => { storage.clear(); return loadModeConfigStore() }
const runtime = (store, id = 'attack-defense', platform = 'pc') => buildRuntimeModeData(profile(store, id), platform, 'skyport')
function oldStore() {
  const store = clone(fresh())
  store.version = 47
  for (const id of ['attack-defense', 'winner-takes-all']) {
    const before = syncModeMapFromAttackDefense('skyport', clone(legacy.pc.stages), { skyport: clone(legacy.pc.props) }, { skyport: clone(legacy.pc.deploy) })
    profile(store, id).platformMaps.pc.skyport = before
    profile(store, id).maps = profile(store, id).platformMaps.pc
  }
  return store
}

test('PC ordinary attack/defense shows patch-565 positions and separates post-event C3 into S4', () => {
  const store = fresh(), result = runtime(store)
  assert.equal(store.version, 83)
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.map.stages.map((s) => s.spawns.length), [4, 5, 6, 4])
  assert.deepEqual(result.map.stages[2].points.map((p) => p.name), ['据点C1', '据点C2'])
  const b = result.map.stages[1]
  assert.deepEqual(b.attackSpawns, [[-131.01196, 141.21781], [-116.64527, 140.25375], [-124.58957, 140.25375]])
  const boats = result.map.deploy.S2.defense.find((v) => v.icon === 'mtt')
  assert.equal(boats.num, 3)
  assert.equal(boats.spawnUid, 'spawn_ad_pc_skyport_s2_defense_179bujk')
  assert.equal(result.map.deploy.S2.attack.find((v) => v.icon === 'sxzjc').spawnUid, 'spawn_ad_pc_skyport_s2_attack_i8ti2y')
  const g1 = result.map.deploy.S3.defense.find((v) => v.icon === 'g1bzc')
  assert.ok(g1)
  assert.equal(g1.cooldownKnown, false)
  assert.ok(!result.map.deploy.S3.defense.some((v) => v.icon === 'zztk'))
  const rule = result.map.vehicleRefreshRules.find((r) => r.objective === 'S2')
  const point = result.map.vehicleRefreshPoints.find((p) => p.uid === rule.refreshPointUid)
  assert.equal(rule.vehicle.icon, 'lstjp')
  assert.deepEqual([point.lat, point.lng], [-112.02618, 165.11853])
  assert.match(String(rule.trigger.value), /剩余兵力低于80%/)
  assert.equal(rule.note, '')
  assert.equal(rule.trigger.type, 'map-event')
})

test('Zipline facilities use the original mobile sprite and limit ruin facilities to S4', () => {
  const result = runtime(fresh()).map
  const props = result.props.filter((p) => p.name === '滑索')
  assert.equal(props.length, 40)
  assert.equal(props.filter((p) => !p.stage).length, 30)
  assert.equal(props.filter((p) => p.stage === 'S4').length, 10)
  assert.ok(props.every((p) => p.icon === 'q_hs'))
  assert.equal(snapshot.sharedZiplineProps.length, 30)
  const icon = fs.readFileSync(path.join(root, 'public/icons/map-props/q_hs.png'))
  assert.equal(icon.readUInt32BE(16), 34)
  assert.equal(icon.readUInt32BE(20), 34)
  assert.equal(crypto.createHash('sha256').update(icon).digest('hex'),
    snapshot.source.ziplineIcon.sha256)
})

test('Commander uses shared replacements with its own verified table and distinct template/reference cooldowns', () => {
  const store = fresh(), ordinary = runtime(store).map, commander = runtime(store, 'winner-takes-all').map
  const locations = (stage) => stage.spawns.map(({ uid, lat, lng }) => ({ uid, lat, lng }))
  assert.deepEqual(commander.stages.map(locations), ordinary.stages.map(locations))
  assert.deepEqual(commander.stages[0].attackSpawns, [[-126.50834, 172.38576], [-167.306875, 194.66318]])
  assert.equal(commander.vehicleRefreshRules.length, 11)
  assert.equal(commander.deploy.S3.defense[0].icon, 'g1bzc')
  assert.equal(commander.deploy.S2.defense.find((v) => v.icon === 'mtt').num, 3)
  const tank = commander.deploy.S2.defense.find((v) => v.icon === 'qxtk')
  assert.equal(tank.cd, 150)
  assert.notEqual(tank.cooldownKnown, false)
  assert.equal(tank.clientSpawner.mapId, 616)
  assert.equal(ordinary.deploy.S2.defense.find((v) => v.icon === 'qxtk').cd, 90)
  assert.match(map(store, 'winner-takes-all').notes, /MapID=616/)
  assert.ok(commander.vehicleRefreshRules.every((r) => r.uid.startsWith('skyport_pc_commander_')))
  assert.ok(commander.vehicleRefreshRules.every((r) => !ordinary.vehicleRefreshRules.some((o) => o.trigger.value === r.trigger.value)))
  ordinary.stages[1].spawns[0].lat = -999
  assert.notEqual(commander.stages[1].spawns[0].lat, -999)
})

test('616: Osprey is a PC commander flight reference, never a deployable card or a manual refresh', () => {
  const { skyportOspreyFor } = load('src/config/skyportOsprey.ts')
  const mode = 'winner-takes-all'
  const flight = skyportOspreyFor('skyport', 'pc', mode)
  for (const args of [['skyport', 'mobile', mode], ['skyport', 'pc', 'attack-defense'],
    ['skyport', 'pc', 'custom-mode'], ['stormeye', 'pc', mode]]) {
    assert.equal(skyportOspreyFor(...args), null)
  }
  assert.deepEqual(flight.spawn, [-109.49382, 143.61901])
  assert.equal(flight.speedKmh, 130)
  assert.equal(flight.respawnSeconds, 60)
  assert.match(flight.iconUrl, /HUD_Screen_Icon_0117\.png$/)
  const { deploy, vehicleRefreshRules } = runtime(fresh(), mode).map
  assert.ok(Object.values(deploy).every(stage => [...stage.attack, ...stage.defense].every(v => v.icon !== 'ymfg')))
  assert.ok(vehicleRefreshRules.every(rule => rule.vehicle.icon !== 'ymfg'))
})

test('616: the Osprey overlay is exclusive to the S4 event', () => {
  const { skyportOspreyFor, ospreyAtStage } = load('src/config/skyportOsprey.ts')
  const flight = skyportOspreyFor('skyport', 'pc', 'winner-takes-all')
  assert.equal(ospreyAtStage(flight, 'S4'), flight)
  for (const id of ['S1', 'S2', 'S3', 'S5', null, undefined]) assert.equal(ospreyAtStage(flight, id), null)
  assert.equal(ospreyAtStage(null, 'S4'), null)
})

test('616: Osprey closes the native four curves in order, with tangent arrows and no spur to its generator', () => {
  const { skyportOspreyFor } = load('src/config/skyportOsprey.ts')
  const { path, arrows, spawn } = skyportOspreyFor('skyport', 'pc', 'winner-takes-all')
  const quarter = (path.length - 1) / 4
  assert.deepEqual(path.at(-1), path[0])
  assert.deepEqual([0, 1, 2, 3].map(i => path[i * quarter]), [
    [-118.514852, 139.175344], [-86.291556, 127.863685], [-79.162980, 89.109769], [-112.519236, 102.292797],
  ])
  assert.ok(path.every(([lat, lng]) => Math.hypot(lat - spawn[0], lng - spawn[1]) > 0.5))
  const midpoints = [[-103.106078, 141.334707], [-74.897683, 106.220478], [-96.053352, 89.651258], [-122.431511, 121.235152]]
  assert.equal(arrows.length, 4)
  arrows.forEach(({ position, angle }, i) => {
    const [lat, lng] = path[(i + 0.5) * quarter]
    assert.ok(Math.hypot(lat - midpoints[i][0], lng - midpoints[i][1]) < 0.00001)
    const j = path.indexOf(position)
    assert.ok(j > i * quarter && j < (i + 1) * quarter)
    const radians = angle * Math.PI / 180
    const dy = path[j + 1][0] - path[j - 1][0], dx = path[j + 1][1] - path[j - 1][1]
    assert.ok((dy * Math.cos(radians) + dx * Math.sin(radians)) / Math.hypot(dy, dx) > 0.999)
  })
})

test('616: 12 base cards use 16 slots in S1–S3; event hubs do not expose S3 generators', () => {
  const store = fresh()
  const { deploy } = runtime(store, 'winner-takes-all').map
  const cards = Object.values(deploy).flatMap(s => [...s.attack, ...s.defense])
  assert.equal(cards.length, 12)
  assert.ok(cards.every(v => v.deployPositions.length === v.num))
  const positions = cards.flatMap(v => v.deployPositions)
  assert.equal(positions.length, 16)
  assert.equal(new Set(positions.map(p => p.join(','))).size, 16)
  assert.equal(deploy.S1.defense[0].note, '哈夫克2号阵地')
  assert.deepEqual(deploy.S1.defense[0].deployPositions, [[-97.75912, 130.54365]])
  assert.deepEqual(deploy.S4, { attack: [], defense: [] })
  assert.equal(deploy.S3.attack.find(v => v.icon === 'sxzjc').clientSpawner.spawnerIds[0], 'S3_GTI_AAV')
  assert.equal(deploy.S3.defense[0].icon, 'g1bzc')
  assert.ok(!cards.some(v => v.icon === 'cfz'))
  assert.deepEqual(cards.filter(v => v.icon === 'ucb9597').map(v => v.note), ['GTI3号阵地', 'GTI5号阵地'])
  const unknown = [deploy.S1.defense[0], deploy.S3.defense[0]]
  for (const v of cards) {
    if (unknown.includes(v)) {
      assert.equal(deploymentCountLabel(v), '待确认')
      assert.equal(v.cooldownKnown, false)
      assert.equal(v.clientSpawner, undefined)
      continue
    }
    assert.equal(deploymentCountLabel(v), '可重复')
    assert.notEqual(v.cooldownKnown, false)
    assert.equal(v.cd, { sxzjc: 90, mtt: 15, ucb9597: 150, qxtk: 150 }[v.icon])
    assert.equal(v.clientSpawner.mapId, 616)
    assert.equal(v.clientSpawner.spawnerIds.length, v.num)
    assert.equal(v.clientSpawner.section, 'standard')
    assert.equal(v.clientSpawner.singleUse, false)
    assert.equal(v.clientSpawner.templateVehicleCd, v.cd)
  }
  const template = deploy.S1.attack[0]
  assert.equal(deploymentCountLabel({ ...template, deployCount: 3, deployCountKnown: true }), '3')
  assert.equal(deploymentCountLabel({ ...template, clientSpawner: { ...template.clientSpawner, mapId: 165 } }), '待确认')
})

test('S1 landing has eight independent 15s boats; ground rules retain percentage triggers and distinct evidence', () => {
  const { stages, vehicleRefreshRules, vehicleRefreshPoints } = runtime(fresh(), 'winner-takes-all').map
  assert.deepEqual(stages.map(s => s.attackVehicles.length), [9, 1, 1, 0])
  const boats = vehicleRefreshRules.filter(r => r.vehicle.icon === 'cfz')
  assert.equal(boats.length, 8)
  assert.equal(new Set(boats.map(r => r.refreshPointUid)).size, 8)
  assert.deepEqual(boats.map(rule => {
    const point = vehicleRefreshPoints.find(p => p.uid === rule.refreshPointUid)
    assert.deepEqual([rule.objective, rule.side, rule.quantity, rule.vehicle.cd], ['S1', 'attack', 1, 15])
    const context = { mapEvents: ['抢滩登陆'] }
    assert.deepEqual(stages.map((_, currentStageIndex) =>
      evaluateVehicleRefreshRule(rule, context, { stages, currentStageIndex }).eligible), [true, false, false, false])
    return [point.lat, point.lng]
  }), [
    [-173.14353, 166.3701], [-171.799788, 173.52202], [-180.998198, 192.44608], [-179.50962, 196.16112],
    [-173.235885, 194.09832], [-174.680782, 201.28926], [-173.95378, 210.34444], [-171.727295, 216.99902],
  ])
  const ground = vehicleRefreshRules.filter(r => r.vehicle.icon !== 'cfz')
  assert.deepEqual(ground.map(r => r.vehicle.icon), ['lstjp', 'lstjp', 'orvtjc'])
  assert.ok(ground.every(r => r.trigger.value.includes('低于80%')))
  assert.equal(ground[1].vehicle.cooldownKnown, false)
  assert.equal(ground[1].clientSpawner, undefined)
  for (const rule of [ground[0], ground[2]]) {
    assert.equal(rule.clientSpawner.section, 'camp')
    assert.equal(rule.clientSpawner.mapId, 616)
    assert.equal(rule.vehicle.cd, 40)
    assert.notEqual(rule.vehicle.cooldownKnown, false)
    assert.match(rule.note, /40 秒/)
  }
})

test('S4 restores only C3 and exact event-hub membership, without inventing activity or refresh rules', () => {
  const evidencePath = path.join(root, snapshot.source.postEventPhase.file)
  const evidence = fs.existsSync(evidencePath) ? JSON.parse(fs.readFileSync(evidencePath, 'utf8')) : null
  const expectedBases = snapshot.attackDefense.stages.find((stage) => stage.id === 'S4').spawns
  const store = fresh()
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const config = map(store, mode), result = runtime(store, mode)
    const s4 = result.map.stages.find((stage) => stage.id === 'S4')
    assert.deepEqual(s4.points.map((point) => point.name), ['据点C3'])
    assert.deepEqual([s4.points[0].lat, s4.points[0].lng], [-82.77532, 102.83321])
    assert.equal(s4.points[0].capturable.length, 4)
    assert.equal(s4.attackSpawns.length, 2)
    assert.equal(s4.defenseSpawns.length, 2)
    for (const base of expectedBases) {
      const match = s4.spawns.find((spawn) => spawn.uid === base.uid)
      assert.ok(match)
      assert.equal(match.side, base.side) // Both defender hubs serialize raw OwnerCamp=0.
      assert.ok(!config.spawns.some((spawn) => spawn.stageId === 'S3' && spawn.uid === match.uid))
    }
    const objective = config.objectives.find((point) => point.stageId === 'S4')
    const capture = config.zones.find((zone) => zone.uid === objective.captureZoneUid)
    assert.equal(capture.stageId, 'S4')
    assert.equal(capture.objectiveUid, objective.uid)
    assert.equal(capture.verification, 'confirmed')
    assert.equal(config.zones.find((zone) => zone.stageId === 'S4' && zone.role === 'frontline').verification, 'draft')
    assert.deepEqual(s4.attackBaseZone, [])
    assert.deepEqual(s4.defenseBaseZone, [])
    if (mode === 'attack-defense') {
      assert.deepEqual(result.map.deploy.S4.attack.map(v => v.icon), ['sxzjc'])
      assert.deepEqual(result.map.deploy.S4.defense.map(v => v.icon), ['g1bzc'])
      assert.equal(result.map.deploy.S4.attack[0].cooldownKnown, false)
      assert.equal(result.map.deploy.S4.defense[0].cooldownKnown, false)
    } else {
      assert.deepEqual(result.map.deploy.S4, { attack: [], defense: [] })
      assert.ok(config.spawns.filter(s => s.stageId === 'S4').every(s => !s.vehicleDeploy
        && !s.vehicleCategories.length && !s.deployVehicles.length))
      assert.ok(!config.notes.includes('沿用 S3 的两栖'))
    }
    assert.equal(result.map.vehicleRefreshRules.filter((rule) => rule.objective === 'S4').length, 0)
    assert.deepEqual(result.issues, [])
  }
  assert.equal(runtime(store).map.deploy.S4.attack[0].cd, 90)
  assert.equal(runtime(store).map.deploy.S4.defense[0].cd, 90)
  assert.equal(snapshot.source.postEventPhase.activityBoundariesVerified, false)
  if (evidence) {
    assert.equal(evidence.activity.post_event_boundaries_verified, false)
    for (const base of evidence.bases) assert.ok(expectedBases.some((item) => item.uid.endsWith(base.actor.toLowerCase()) && item.side === base.side))
  }
})

test('v49 adds S4 once while preserving earlier edits, deleted facilities, mobile and custom profiles', () => {
  const old = clone(fresh())
  old.version = 49
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const current = map(old, mode)
    for (const field of ['stages', 'zones', 'objectives', 'spawns', 'props']) {
      current[field] = current[field].filter((item) => (item.stageId ?? item.id) !== 'S4')
    }
    current.notes = current.notes.split('\n').filter((line) => line !== SKYPORT_PC_STAGE_FOUR_NOTE).join('\n')
    current.spawns[0].lat = -222
    current.zones[0].points[0] = [-73, 99]
    current.props = current.props.filter((prop) => prop.name !== '滑索')
    current.spawns.push({ ...clone(current.spawns[0]), uid: 'custom_s4_regression', name: '自定义基地' })
  }
  const custom = { ...clone(profile(old, 'attack-defense')), id: 'custom-mode', name: '自定义模式' }
  old.profiles.push(custom)
  const saved = clone(old)
  const migrated = normalizeModeConfigStore(old)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const updated = map(migrated, mode), before = map(saved, mode)
    for (const field of ['stages', 'zones', 'objectives', 'spawns', 'props']) {
      assert.deepEqual(clone(updated[field].filter((item) => (item.stageId ?? item.id) !== 'S4')), before[field])
    }
    assert.deepEqual(clone(map(migrated, mode, 'mobile')), map(saved, mode, 'mobile'))
    assert.equal(updated.stages.filter((stage) => stage.id === 'S4').length, 1)
    assert.equal(updated.props.filter((prop) => prop.stageId === 'S4').length, 10)
    updated.spawns.find((spawn) => spawn.stageId === 'S4').lat = -234
    updated.props = updated.props.filter((prop) => prop.stageId !== 'S4')
    updated.objectives = updated.objectives.filter((point) => point.stageId !== 'S4')
  }
  assert.deepEqual(clone(profile(migrated, 'custom-mode')), custom)
  assert.deepEqual(clone(normalizeModeConfigStore(migrated)), clone(migrated))
  assert.deepEqual(clone(old), saved)
})

test('v47 migration updates known UIDs, preserves custom entities, user names, mobile and unrelated maps', () => {
  const store = oldStore(), current = map(store)
  const attackName = '按计划重命名的基地'
  current.spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_attack_104zqqq').name = attackName
  current.spawns[0].lat = -177
  current.zones.find((z) => z.role === 'frontline').points[0] = [-50, 80]
  current.spawns.push({ ...clone(current.spawns[0]), uid: 'custom_same_name', name: 'GTI3号阵地', lat: -88, lng: 200 })
  current.props.push({ uid: 'custom_prop', stageId: '*', name: '固定机枪', icon: 'q_gdjq', lat: -70, lng: 199, verification: 'draft' })
  store.profiles.push({ ...clone(profile(store, 'attack-defense')), id: 'custom-mode', name: '自定义' })
  const saved = clone(store), mobile = clone(profile(store, 'attack-defense').platformMaps.mobile)
  const migrated = normalizeModeConfigStore(store)
  assert.deepEqual(clone(store), saved)
  assert.equal(map(migrated).spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_attack_104zqqq').name, attackName)
  assert.equal(map(migrated).spawns[0].lat, -177)
  assert.deepEqual(map(migrated).zones.find((z) => z.role === 'frontline').points[0], [-50, 80])
  assert.deepEqual(map(migrated).spawns.find((s) => s.uid === 'custom_same_name'), current.spawns.find((s) => s.uid === 'custom_same_name'))
  assert.ok(map(migrated).props.some((p) => p.uid === 'custom_prop'))
  assert.deepEqual(clone(profile(migrated, 'attack-defense').platformMaps.mobile), mobile)
  assert.deepEqual(clone(profile(migrated, 'custom-mode')), saved.profiles.find((p) => p.id === 'custom-mode'))
  assert.deepEqual(clone(profile(migrated, 'attack-defense').platformMaps.pc.ascent), profile(saved, 'attack-defense').platformMaps.pc.ascent)
  assert.deepEqual(runtime(migrated).issues, [])
  assert.deepEqual(normalizeModeConfigStore(migrated), migrated)
})

test('Migration is persisted once and current-version edits are not re-applied on subsequent loads', () => {
  storage.set(MODE_CONFIG_STORAGE_KEY, JSON.stringify(oldStore()))
  const before = writes
  const migrated = loadModeConfigStore()
  assert.equal(writes, before + 1)
  const spawn = map(migrated).spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_attack_104zqqq')
  spawn.lat = -123
  const g1 = map(migrated).spawns.flatMap((s) => s.deployVehicles).find((v) => v.icon === 'g1bzc')
  Object.assign(g1, { cd: 75, cooldownKnown: true })
  storage.set(MODE_CONFIG_STORAGE_KEY, JSON.stringify(migrated))
  const loaded = loadModeConfigStore()
  assert.equal(writes, before + 1)
  assert.equal(map(loaded).spawns.find((s) => s.uid === spawn.uid).lat, -123)
  assert.equal(map(loaded).spawns.flatMap((s) => s.deployVehicles).find((v) => v.icon === 'g1bzc').cd, 75)
})

test('v48 -> v49 updates commander records without moving edited bases, restoring props or changing ordinary mode', () => {
  const old = clone(fresh())
  old.version = 48
  const commander = map(old, 'winner-takes-all')
  const moved = commander.spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_attack_104zqqq')
  moved.lat = -222
  commander.props = commander.props.filter((p) => p.name !== '滑索')
  commander.vehicleRefreshPoints = []
  commander.vehicleRefreshRules = []
  commander.spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_defense_179bujk').deployVehicles = []
  const down = commander.spawns.find((s) => s.uid === 'spawn_ad_pc_skyport_s2_defense_1hf3ly1')
  down.deployVehicles = [clone(snapshot.attackDefense.deploy.S2.defense.find((v) => v.icon === 'mtt'))]
  down.deployVehicles[0].num = 1
  const beforeAttack = clone(map(old))
  const result = normalizeModeConfigStore(old)
  const updated = map(result, 'winner-takes-all')
  assert.equal(updated.spawns.find((s) => s.uid === moved.uid).lat, -222)
  assert.equal(updated.props.filter((p) => p.name === '滑索' && p.stageId === '*').length, 0)
  assert.equal(updated.props.filter((p) => p.name === '滑索' && p.stageId === 'S4').length, 10)
  assert.equal(updated.vehicleRefreshRules.length, 11)
  assert.equal(runtime(result, 'winner-takes-all').map.deploy.S2.defense.find((v) => v.icon === 'mtt').num, 3)
  assert.deepEqual(clone(map(result)), beforeAttack)
  assert.deepEqual(normalizeModeConfigStore(result), result)
})

test('v77 migrates the PC commander once without resetting custom cards, deleted entries, notes or other platforms', () => {
  const old = fresh()
  old.version = 77
  const id = 'winner-takes-all', target = map(old, id)
  const draft = clone(snapshot.commanderDraft)
  const { withSkyportPcHotfix } = load('src/config/skyportPcHotfix.ts')
  const prior = withSkyportPcHotfix(syncModeMapFromAttackDefense('skyport', draft.stages,
    { skyport: draft.props }, { skyport: draft.deploy }), id)
  for (const key of ['spawns', 'vehicleRefreshRules', 'vehicleRefreshPoints', 'notes']) target[key] = prior[key]
  const stock = normalizeModeConfigStore(clone(old))
  const expected = fresh()
  assert.deepEqual(runtime(stock, id).map, runtime(expected, id).map)
  target.spawns[0].name = '一号自定义'
  target.spawns[1].lat = -231
  const dock = target.spawns.find(s => s.name === 'GTI3号阵地')
  Object.assign(dock.deployVehicles[0], { cd: 75, cooldownKnown: true, deployCount: 3, num: 2,
    deployPositions: [[-125, 112], [-125, 113]] })
  dock.deployVehicles.splice(1, 1)
  target.spawns.push({ ...clone(dock), uid: 'custom_dock' })
  target.spawns.find(s => s.name === '哈夫克1号阵地').deployVehicles = []
  target.vehicleRefreshRules[0].note = '自定义说明'
  target.vehicleRefreshRules = target.vehicleRefreshRules.filter(r => r.objective !== 'S3')
  target.notes += '\n保留我的备注'
  const before = clone(old)
  storage.set(MODE_CONFIG_STORAGE_KEY, JSON.stringify(old))
  const count = writes
  const migrated = loadModeConfigStore(), result = map(migrated, id)
  assert.equal(writes, count + 1)
  assert.deepEqual(clone(map(migrated)), map(before))
  for (const mode of ['attack-defense', id]) assert.deepEqual(clone(map(migrated, mode, 'mobile')), map(before, mode, 'mobile'))
  assert.equal(result.spawns[0].name, '一号自定义')
  assert.equal(result.spawns[0].lat, -126.50834)
  assert.equal(result.spawns[1].lat, -231)
  assert.ok(!result.spawns.some(s => s.stageId === 'S1' && s.deployVehicles.some(v => v.icon === 'qxtk')))
  const cards = result.spawns.find(s => s.uid === dock.uid).deployVehicles
  assert.equal(cards.length, 1)
  assert.deepEqual([cards[0].icon, cards[0].cd, cards[0].num, deploymentCountLabel(cards[0])], ['ucb9597', 75, 2, '3'])
  assert.deepEqual(cards[0].deployPositions, dock.deployVehicles[0].deployPositions)
  assert.equal(result.spawns.find(s => s.uid === 'custom_dock').deployVehicles[0].icon, 'cfz')
  assert.equal(result.vehicleRefreshRules[0].note, '自定义说明')
  assert.ok(!result.vehicleRefreshRules.some(r => r.objective === 'S3'))
  assert.ok(result.notes.includes('保留我的备注'))
  assert.equal(result.vehicleRefreshRules.filter(r => r.vehicle.icon === 'cfz').length, 8)
  result.vehicleRefreshRules.pop()
  storage.set(MODE_CONFIG_STORAGE_KEY, JSON.stringify(migrated))
  assert.deepEqual(clone(map(loadModeConfigStore(), id)), clone(result))
  assert.equal(writes, count + 1)
})

test('v79 removes only inherited S4 cards, keeping S3, user changes and deleted landing boats intact', () => {
  const id = 'winner-takes-all', old = fresh()
  old.version = 78
  const target = map(old, id)
  const hubs = target.spawns.filter(s => s.stageId === 'S4')
  const stage3 = target.spawns.filter(s => s.stageId === 'S3').flatMap(s => s.deployVehicles)
  for (const [index, icon] of [[0, 'sxzjc'], [3, 'g1bzc']]) {
    const card = clone(stage3.find(v => v.icon === icon))
    Object.assign(hubs[index], { deployVehicles: [card], vehicleDeploy: true, vehicleCategories: [card.category] })
  }
  hubs[0].name = '自定义前线'
  hubs[0].lat = -100
  target.notes = 'S4 为大事件后的 C3 阶段，双方各两个基地，沿用 S3 的两栖装甲运输车和 G1 生成位。C 区主轮廓仅供参考，事件后攻守活动区待核实。\n我的备注'
  const removed = target.vehicleRefreshRules.pop()
  target.vehicleRefreshPoints = target.vehicleRefreshPoints.filter(p => p.uid !== removed.refreshPointUid)
  const migrated = normalizeModeConfigStore(old)
  const updated = map(migrated, id)
  assert.deepEqual(runtime(migrated, id).map.deploy.S4, { attack: [], defense: [] })
  assert.deepEqual(runtime(migrated, id).map.deploy.S3, runtime(old, id).map.deploy.S3)
  assert.equal(updated.spawns.find(s => s.name === '自定义前线').lat, -100)
  assert.ok(updated.notes.includes('均不提供载具部署') && updated.notes.endsWith('我的备注'))
  assert.equal(updated.vehicleRefreshRules.length, 10)
  assert.equal(updated.vehicleRefreshPoints.length, 10)
  assert.deepEqual(clone(map(migrated)), clone(map(old)))
  assert.deepEqual(clone(map(migrated, id, 'mobile')), clone(map(old, id, 'mobile')))
  const custom = clone(stage3.find(v => v.icon === 'mtt'))
  hubs[0].deployVehicles.push(custom)
  hubs[3].deployVehicles[0].num = 2
  const edited = normalizeModeConfigStore(old)
  const event = runtime(edited, id).map.deploy.S4
  assert.deepEqual(event.attack.map(v => v.icon), ['mtt'])
  assert.equal(event.defense[0].num, 2)
  assert.deepEqual(map(edited, id).spawns.find(s => s.uid === hubs[0].uid).vehicleCategories, [custom.category])
  assert.deepEqual(normalizeModeConfigStore(migrated), migrated)
})

test('Export/import retains unknown cooldown semantics and all new refresh point associations', () => {
  const store = fresh(), exported = buildOfficialModeData(profile(store, 'attack-defense'), 'pc', 'skyport')
  const imported = importModeConfigData(store, clone(exported), 'pc')
  const after = buildOfficialModeData(profile(imported.store, 'attack-defense'), 'pc', 'skyport')
  assert.deepEqual(after.maps.skyport, exported.maps.skyport)
  assert.equal(after.maps.skyport.deploy.S3.defense[0].cooldownKnown, false)
})

test('Inherited 80% threshold remains a stage-specific percentage confirmation, not 80 absolute tickets', () => {
  const result = runtime(fresh()).map
  const rule = result.vehicleRefreshRules.find((r) => r.objective === 'S2')
  const context = { tickets: { attack: 0, defense: null }, matchTimeSeconds: null, objectiveCountdowns: {}, objectiveStates: {}, mapEvents: [] }
  const evaluation = evaluateVehicleRefreshRule(rule, context, { stages: result.stages, currentStageIndex: 1 })
  assert.equal(evaluation.eligible, false)
  assert.match(evaluation.reason, /80%/)
  const first = result.vehicleRefreshRules.find((r) => r.objective === 'S1')
  const third = result.vehicleRefreshRules.find((r) => r.objective === 'S3')
  context.mapEvents.push(first.trigger.value)
  assert.equal(evaluateVehicleRefreshRule(third, context, { stages: result.stages, currentStageIndex: 2 }).eligible, false)
  assert.equal(evaluateVehicleRefreshRule(rule, context, { stages: result.stages, currentStageIndex: 1 }).eligible, false)
  context.mapEvents.push(rule.trigger.value)
  assert.equal(evaluateVehicleRefreshRule(rule, context, { stages: result.stages, currentStageIndex: 1 }).eligible, true)
})

test('v50 adopts 80% for both PC S2 FSV rules while preserving coordinates, notes, custom rules and mobile', () => {
  const old = clone(fresh())
  old.version = 50
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const current = map(old, mode)
    const rule = current.vehicleRefreshRules.find((item) => item.objective === 'S2')
    rule.trigger.value = `${mode} · S2 · 低兵力刷新（阈值待核实）`
    rule.note = '我的备注\n按用户要求，沿用原 S2 ORV 的80%兵力条件。'
    current.vehicleRefreshPoints.find((point) => point.uid === rule.refreshPointUid).lat = -222
    current.vehicleRefreshRules.push({ ...clone(rule), uid: 'custom_s2_fsv' })
  }
  old.profiles.push({ ...clone(profile(old, 'attack-defense')), id: 'custom-mode', name: '自定义' })
  const before = clone(old)
  const migrated = normalizeModeConfigStore(old)
  assert.equal(migrated.version, 83)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const updated = map(migrated, mode)
    const rule = updated.vehicleRefreshRules.find((item) => item.objective === 'S2' && item.uid !== 'custom_s2_fsv')
    assert.match(rule.trigger.value, /S2 · 进攻方剩余兵力低于80%/)
    assert.equal(rule.note, '我的备注')
    const prior = clone(map(before, mode))
    const savedRule = prior.vehicleRefreshRules.find((item) => item.uid === rule.uid)
    savedRule.trigger = clone(rule.trigger)
    savedRule.note = rule.note
    prior.updatedAt = updated.updatedAt
    assert.deepEqual(clone(updated), prior)
    assert.deepEqual(clone(map(migrated, mode, 'mobile')), map(before, mode, 'mobile'))
    rule.trigger.value = '我之后修改的条件'
  }
  assert.deepEqual(clone(profile(migrated, 'custom-mode')), profile(before, 'custom-mode'))
  assert.deepEqual(clone(normalizeModeConfigStore(migrated)), clone(migrated))
  assert.deepEqual(clone(old), before)
})

test('v51 does not recreate deleted S2 rules or repurpose a changed vehicle identity', () => {
  const old = clone(fresh())
  old.version = 50
  map(old).vehicleRefreshRules = map(old).vehicleRefreshRules.filter((rule) => rule.objective !== 'S2')
  const repurposed = map(old, 'winner-takes-all').vehicleRefreshRules.find((rule) => rule.objective === 'S2')
  repurposed.vehicle = clone(map(old, 'winner-takes-all').vehicleRefreshRules.find((rule) => rule.objective === 'S3').vehicle)
  repurposed.trigger.value = '我改成了另一辆车的规则'
  const before = clone(old)
  const migrated = normalizeModeConfigStore(old)
  for (const mode of ['attack-defense', 'winner-takes-all']) assert.deepEqual(clone(map(migrated, mode)), map(before, mode))
})
