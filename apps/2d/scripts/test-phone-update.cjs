const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const api = createConfigLoader()('src/utils/modeConfigStorage.ts')
const { withFlashpointStageFour } = createConfigLoader()('src/config/flashpointStageFour.ts')
const old = createConfigLoader(undefined, {
  // A real pre-v82 phone map still had the three original phases.
  '../config/flashpointStageFour': { withFlashpointStageFour: m => m },
  '../config/phoneUpdate': { withPhoneUpdate: m => m, phoneMapIds: [] },
})('src/utils/modeConfigStorage.ts')
const storage = new Map()
const previous = globalThis.localStorage
let writes = 0
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { writes++; storage.set(key, value) },
}
test.after(() => {
  if (previous === undefined) delete globalThis.localStorage
  else globalThis.localStorage = previous
})
const clean = value => JSON.parse(JSON.stringify(value, (key, v) => ['updatedAt', 'createdAt'].includes(key) ? undefined : v))
const factory = api.normalizeModeConfigStore(api.loadModeConfigStore())
const v79 = () => ({ ...old.loadModeConfigStore(), version: 79 })
const winner = store => store.profiles.find(p => p.id === 'winner-takes-all')
const mobile = store => winner(store).platformMaps.mobile
const maps = { ascent: [601, 54, 9], trench: [605, 107, 2], ember: [602, 33, 1], brokentrack: [606, 111, 11], fault: [611, 151, 20] }

test('v79 stock migration is persisted once; both modes match fresh installs without changing PC or other maps', () => {
  const before = v79()
  const original = old.normalizeModeConfigStore(before)
  storage.set(api.MODE_CONFIG_STORAGE_KEY, JSON.stringify(before))
  const next = api.loadModeConfigStore()
  assert.equal(next.version, 84)
  assert.deepEqual(clean(next), clean(factory))
  assert.deepEqual(clean(api.loadModeConfigStore()), clean(next))
  assert.equal(writes, 1)
  for (const p of next.profiles) {
    const prior = original.profiles.find(q => q.id === p.id).platformMaps
    assert.deepEqual(clean(p.platformMaps.pc), clean({ ...prior.pc, flashpoint: withFlashpointStageFour(prior.pc.flashpoint) }))
    for (const [id, m] of Object.entries(prior.mobile)) {
      if (!maps[id] && id !== 'flashpoint') assert.deepEqual(clean(p.platformMaps.mobile[id]), clean(m))
    }
  }
  storage.clear()
})

test('twelve runtime maps keep mobile-only deployments, complete ropes and stage-bound refresh rules after export', () => {
  for (const profile of factory.profiles) {
    const wta = profile.id === 'winner-takes-all'
    for (const [id, pair] of Object.entries({ ...maps, flashpoint: [603, 75, 11] })) {
      const { map, issues } = api.buildRuntimeModeData(profile, 'mobile', id)
      assert.deepEqual(issues, [])
      const cards = Object.values(map.deploy).flatMap(s => [...s.attack, ...s.defense])
      assert.ok(cards.length && cards.every(c => c.clientSpawner.platform === 'mobile' &&
        c.clientSpawner.mapId === pair[wta ? 0 : 1] && c.deployPositions.length === c.num))
      const lines = new Map()
      for (const { zipline: z } of map.props) if (z) {
        if (!lines.has(z.lineId)) lines.set(z.lineId, [])
        lines.get(z.lineId).push(z.endpoint)
      }
      assert.equal(lines.size, pair[2])
      for (const endpoints of lines.values()) assert.deepEqual(endpoints.sort(), ['green', 'red'])
      const all = map.stages.flatMap(s => [...s.attackVehicles, ...s.defenseVehicles])
      assert.equal(all.length, map.vehicleRefreshRules.length)
      const exported = api.buildOfficialModeData(profile, 'mobile', id)
      const imported = api.importModeConfigData(factory, exported).store.profiles.find(p => p.id === profile.id)
      assert.deepEqual(api.buildOfficialModeData(imported, 'mobile', id).maps, exported.maps)
    }
  }
})

test('winner ticket thresholds, special events and linked hubs are independent of ordinary gameplay', () => {
  const { ascent, trench, ember } = mobile(factory)
  const thresholds = m => m.vehicleRefreshRules.filter(r => r.trigger.type === 'tickets')
    .map(r => r.objective + ':' + r.trigger.value).sort()
  assert.deepEqual(thresholds(ascent), ['S1:135', 'S1:50', 'S2:115', 'S3:115', 'S4:100'])
  assert.deepEqual(thresholds(trench), ['S1:100', 'S1:145', 'S2:125', 'S2:50', 'S3:125', 'S4:95', 'S5:75'])
  const boats = ascent.vehicleRefreshRules.filter(r => r.vehicle.icon === 'cfz')
  assert.equal(new Set(boats.map(r => r.refreshPointUid)).size, 8)
  assert.ok(boats.every(r => r.objective === 'S1' && r.vehicle.cd === 5))
  assert.equal(ascent.stages.length, 5)
  assert.equal(ascent.zones.find(z => z.stageId === 'S1' && z.role === 'attack-base').points.length, 38)
  assert.equal(ember.zones.find(z => z.role === 'frontline').points.length, 35)
  assert.equal(ember.spawns.filter(s => s.stageId === 'S1' && s.side === 'defense').length, 2)
  assert.equal(trench.spawns.filter(s => s.stageId === 'S2' && s.side === 'defense').length, 1)
  assert.equal(trench.vehicleRefreshRules.filter(r => r.trigger.type === 'objective-countdown').length, 1)
})

test('v79 edits, deletions, custom profiles and later changes survive reload', () => {
  const before = v79()
  const map = mobile(before).ascent
  map.objectives[0].lat -= 2
  map.notes = '我的战术'
  const point = map.spawns.find(s => s.deployVehicles.length)
  point.deployVehicles = []
  point.vehicleDeploy = false
  point.vehicleCategories = []
  map.vehicleRefreshRules.pop()
  before.profiles.push({ ...structuredClone(winner(before)), id: 'my-mode' })
  const observed = api.normalizeModeConfigStore(before)
  const updated = mobile(observed).ascent
  assert.equal(updated.objectives[0].lat, map.objectives[0].lat)
  assert.match(updated.notes, /我的战术/)
  assert.deepEqual(updated.spawns.find(s => s.uid === point.uid).deployVehicles, [])
  assert.equal(updated.vehicleRefreshRules.length, map.vehicleRefreshRules.length)
  assert.deepEqual(clean(observed.profiles.at(-1)), clean(old.normalizeModeConfigStore(before).profiles.at(-1)))
  updated.spawns[0].lng += 2
  assert.deepEqual(clean(api.normalizeModeConfigStore(observed)), clean(observed))
})

const phone = createConfigLoader()('src/config/phoneUpdate.ts')
const { deploymentCountLabel } = createConfigLoader()('src/utils/deployVehicleCounts.ts')
function v80() {
  const store = structuredClone(factory)
  const prior = v79()
  store.version = 80
  for (const p of store.profiles) {
    p.platformMaps.mobile.flashpoint = prior.profiles.find(q => q.id === p.id).platformMaps.mobile.flashpoint
    for (const id of Object.keys(maps)) p.platformMaps.mobile[id] = phone.withPhoneUpdate({ mapId: id }, p.id, 80)
  }
  return JSON.parse(JSON.stringify(store))
}

test('v80 to v81: manual LD3000 positions, normal AA and ticket rules agree with the Android worlds', () => {
  const upgraded = api.normalizeModeConfigStore(v80())
  assert.equal(upgraded.version, 84)
  assert.deepEqual(clean(upgraded), clean(factory))
  assert.deepEqual(clean(api.normalizeModeConfigStore(upgraded)), clean(upgraded))
  for (const p of upgraded.profiles) {
    for (const [id, targets, aa] of [
      ['ascent', [-167.17354, -140.42666], 3],
      ['trench', [-165.9923333, -170.4738333, -177.9831667], 2],
      ['fault', [-109.7684119, -79.2613157, -174.7661168], 6],
      ['brokentrack', [], 0], ['ember', [], 0],
    ]) {
      const { map } = api.buildRuntimeModeData(p, 'mobile', id)
      const guns = map.props.filter(v => v.icon === 'q_hsp')
      assert.deepEqual(guns.map(g => g.lat).sort(), targets.sort())
      assert.ok(guns.every(g => g.name === '火神炮'))
      assert.equal(map.props.filter(v => v.icon === 'q_gdaap').length, aa)
      if (id === 'fault') {
        const rule = map.vehicleRefreshRules.find(r => r.clientSpawner?.spawnerIds.includes('S1_GTI_Camp_AA'))
        assert.equal(rule.objective, 'S2')
        assert.equal(rule.trigger.value, p.id === 'winner-takes-all' ? 160 : 200)
      }
    }
  }
})

test('v81 distinguishes disabled limits from missing sources, explicit caps and concurrent slots', () => {
  for (const p of factory.profiles) {
    const cards = Object.keys(maps).flatMap(k => p.platformMaps.mobile[k].spawns.flatMap(s => s.deployVehicles))
    const disabled = cards.filter(v => !v.clientSpawner.singleUse)
    const capped = cards.filter(v => v.clientSpawner.singleUse)
    assert.equal(disabled.length, p.id === 'winner-takes-all' ? 15 : 65)
    assert.equal(capped.length, p.id === 'winner-takes-all' ? 44 : 0)
    for (const v of capped) assert.equal(deploymentCountLabel(v), String(v.clientSpawner.singleUseLimit))
    for (const v of disabled) {
      assert.equal(deploymentCountLabel(v), '未限次')
      assert.equal(v.num, v.deployPositions.length)
      assert.equal(v.cd, v.clientSpawner.templateVehicleCd)
      assert.equal(deploymentCountLabel({ ...v, deployCountKnown: true, deployCount: 2 }), '2')
      assert.equal(deploymentCountLabel({ ...v, clientSpawner: { ...v.clientSpawner, spawnerIds: ['missing'] } }), '待确认')
    }
  }
})

test('v81 retains edited and deleted markers and does not reset customized refresh rules or counts', () => {
  const store = v80()
  const { ascent, fault } = mobile(store)
  const marker = ascent.props.find(p => p.lat === -140.427)
  marker.name = '手动标注'
  marker.lat = -123
  ascent.props = ascent.props.filter(p => p.lat !== -167.174)
  fault.vehicleRefreshRules[0].trigger.value = 121
  const card = ascent.spawns.flatMap(s => s.deployVehicles).find(v => v.icon === 'tjzsj')
  card.deployCount = 9
  const next = mobile(api.normalizeModeConfigStore(store))
  const saved = next.ascent.props.find(p => p.uid === marker.uid)
  assert.equal(saved.name, marker.name)
  assert.equal(saved.lat, -123)
  assert.equal(next.ascent.props.filter(p => p.icon === 'q_hsp').length, 1)
  assert.equal(next.fault.vehicleRefreshRules[0].trigger.value, 121)
  assert.equal(next.ascent.spawns.flatMap(s => s.deployVehicles).find(v => v.icon === 'tjzsj').deployCount, 9)
})

test('v82 Flashpoint uses the mobile sectors, linked hubs and manual weapons in both modes', () => {
  for (const p of factory.profiles) {
    const m = p.platformMaps.mobile.flashpoint
    assert.deepEqual(m.zones.map(z => z.points.length), [18, 12, 48, 23, 29, 27, 26, 6, 4, 21, 52, 9, 12, 4, 21, 52, 9, 12, 4])
    assert.equal(m.objectives.length, 5 + 2)
    assert.equal(m.spawns.length, 11 + 4)
    assert.deepEqual(m.spawns.filter(s => s.stageId === 'S3' && s.side === 'attack').map(s => s.lat),
      [-127.4809578, -141.9267348])
    const props = icon => m.props.filter(q => q.icon === icon)
    assert.deepEqual(props('q_hsp').map(q => [q.stageId, q.lat, q.lng]), [
      ['S1', -144.5053833, 98.262461], ['S2', -132.4506839, 151.0129183],
    ])
    assert.equal(props('q_gdaap').length, 0)
    assert.equal(props('q_gdjq').length, 16)
    assert.equal(props('q_gddyx').length, 6)
    assert.equal(props('q_zjbjz').length, 2)
    assert.equal(props('q_hs').filter(q => q.zipline.orientation === 'vertical').length, 18)
    assert.equal(m.vehicleRefreshRules.length, 0)
  }
})

test('v82 Flashpoint keeps Camp cooldowns, Standard quotas and simultaneous slot counts separate', () => {
  for (const p of factory.profiles) {
    const wta = p.id === 'winner-takes-all'
    const { deploy } = api.buildRuntimeModeData(p, 'mobile', 'flashpoint').map
    const cards = Object.values(deploy).flatMap(s => [...s.attack, ...s.defense])
    assert.equal(cards.length, 13 + 4)
    assert.equal(cards.reduce((sum, c) => sum + c.num, 0), 18 + 6)
    assert.equal(cards.filter(c => deploymentCountLabel(c) === '未限次').length, wta ? 8 : 17)
    const get = icon => deploy.S1.attack.find(c => c.icon === icon)
    for (const [icon, cd, limit] of [['lstjp', wta ? 150 : 90, '3'], ['xnzsj', 100, '2'], ['orvtjc', wta ? 80 : 40, '3']]) {
      const c = get(icon)
      assert.equal(c.cd, cd)
      assert.equal(deploymentCountLabel(c), wta ? limit : '未限次')
    }
    assert.equal(get('xnzsj').clientSpawner.section, 'camp')
    assert.equal(get('xnzsj').clientSpawner.singleUse, false)
    assert.equal(get('atvqdxc').num, 2)
    assert.equal(cards.filter(v => v.icon === 'orvtjc').length, 1)
    const scout = get('xnzsj')
    assert.equal(deploymentCountLabel({ ...scout, deployCountKnown: false,
      clientSpawner: { ...scout.clientSpawner, spawnerIds: ['not-a-slot'] } }), '待确认')
  }
})

test('v81 upgrades only stock mobile Flashpoint, keeping customizations and deletions across reloads', () => {
  const before = structuredClone(factory)
  const legacy = v79()
  before.version = 81
  for (const p of before.profiles) {
    p.platformMaps.mobile.flashpoint = legacy.profiles.find(q => q.id === p.id).platformMaps.mobile.flashpoint
  }
  const upgrade = () => api.normalizeModeConfigStore(JSON.parse(JSON.stringify(before)))
  assert.deepEqual(clean(upgrade()), clean(factory))
  const m = mobile(before).flashpoint
  m.notes = '我的临界点'
  const [s1, s2, s3] = m.props.filter(x => x.icon === 'q_gdaap')
  s1.name = '我的炮台'
  s1.lat = -144
  m.props.splice(m.props.indexOf(s2), 1)
  s3.name = '保留我的标记'
  m.spawns[0].deployVehicles[0].deployCount = 7
  mobile(before).trench.props.pop()
  before.profiles.push({ ...structuredClone(winner(before)), id: 'custom-flashpoint' })
  const next = upgrade()
  const updated = mobile(next).flashpoint
  assert.match(updated.notes, /我的临界点/)
  const first = updated.props.find(q => q.uid === s1.uid)
  assert.deepEqual([first.name, first.lat, first.icon], ['我的炮台', -144, 'q_hsp'])
  assert.ok(!updated.props.some(q => q.uid === s2.uid))
  assert.equal(updated.props.find(q => q.uid === s3.uid).name, s3.name)
  assert.equal(updated.spawns[0].deployVehicles[0].deployCount, 7)
  assert.deepEqual(clean(mobile(next).trench), clean(mobile(before).trench))
  assert.deepEqual(clean(next.profiles.at(-1).platformMaps.mobile.flashpoint), clean(old.normalizeModeConfigStore(before).profiles.at(-1).platformMaps.mobile.flashpoint))
  assert.deepEqual(clean(next), clean(api.normalizeModeConfigStore(next)))
})

test('v83 Ember mobile props match the 1809×1279 gameplay capture across both modes', () => {
  // Independent icon centers (pixels). Transform fitted from the five S1 hubs,
  // not from the props being tested. Do not bundle the screenshot or player ID.
  const byIcon = {
    q_zjbjz: [[378,969],[308,670],[360,491],[600,852],[578,648],[723,358],
      [945,953],[1180,729],[1053,513],[1260,285],[1372,895],[1318,598]],
    q_gddyx: [[823,632],[1066,441],[979,603],[839,429],[1234,636],[729,260],[954,937],
      [1047,621],[890,513],[900,570],[508,798],[633,618],[583,649]],
    q_gdjq: [[951,465]],
  }
  for (const p of factory.profiles) {
    const { map, issues } = api.buildRuntimeModeData(p, 'mobile', 'ember')
    assert.deepEqual(issues, [])
    assert.equal(map.props.length, 28)
    for (const [icon, centers] of Object.entries(byIcon)) {
      const points = map.props.filter(s => s.icon === icon)
      assert.equal(points.length, centers.length)
      for (const [x, y] of centers) {
        const matches = points.filter(s => Math.hypot(s.lng * 7.395 - x, -s.lat * 7.395 - 357.73 - y) < 2.5)
        assert.equal(matches.length, 1, p.id + '/' + icon + '/' + x + ',' + y)
        assert.equal(matches[0].stage, '')
      }
    }
    assert.deepEqual(map.props.filter(q => q.zipline).map(q => q.zipline.endpoint).sort(), ['green', 'red'])
    assert.equal(new Set(p.platformMaps.mobile.ember.props.map(q => q.uid)).size, 28)
  }
})

test('v83 repairs only v80–82 Ember omissions and respects both older and subsequent deletions', () => {
  const sample = mobile(factory).ember.props.find(q => q.lng === 111.164)
  const legacy = v79()
  mobile(legacy).ember.props = mobile(legacy).ember.props.filter(q => q.uid !== sample.uid)
  assert.ok(!mobile(api.normalizeModeConfigStore(legacy)).ember.props.some(q => q.uid === sample.uid))
  for (const version of [80, 81, 82]) {
    const before = structuredClone(factory)
    before.version = version
    for (const p of before.profiles) {
      p.platformMaps.mobile.ember = phone.withPhoneUpdate({ mapId: 'ember' }, p.id, version)
      assert.equal(p.platformMaps.mobile.ember.props.filter(q => q.icon === 'q_gddyx').length, 6)
    }
    assert.deepEqual(clean(api.normalizeModeConfigStore(before)), clean(factory))
    const current = mobile(before).ember
    current.props.push({ ...sample, lat: -90, name: '我移动过' })
    current.props.push({ ...sample, uid: 'my-box', lat: -107.974, lng: 144.087 })
    current.notes = '自定义'
    current.vehicleRefreshRules[0].trigger.value = 123
    const next = api.normalizeModeConfigStore(before)
    const m = mobile(next).ember
    assert.equal(m.props.length, 28)
    assert.equal(m.props.find(q => q.uid === sample.uid).lat, -90)
    assert.equal(m.props.find(q => q.lng === 144.087).uid, 'my-box')
    assert.equal(m.notes, '自定义')
    assert.equal(m.vehicleRefreshRules[0].trigger.value, 123)
    m.props.pop()
    assert.deepEqual(clean(api.normalizeModeConfigStore(next)), clean(next))
  }
})
