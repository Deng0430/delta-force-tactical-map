const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const load = createConfigLoader()
const api = load('src/utils/modeConfigStorage.ts')
const beforeEvent = createConfigLoader(undefined, {
  '../config/flashpointStageFour': { withFlashpointStageFour: m => m },
})('src/utils/modeConfigStorage.ts')
const { infantrySpawnAreasForObjective: objective, infantrySpawnAreasForBase: base } = load('src/config/infantrySpawnAreas.ts')
const previous = globalThis.localStorage
const data = new Map()
let writes = 0
globalThis.localStorage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => { writes++; data.set(key, value) },
}
test.after(() => {
  if (previous === undefined) delete globalThis.localStorage
  else globalThis.localStorage = previous
})
const defaults = api.loadModeConfigStore()
const v83 = () => ({ ...beforeEvent.loadModeConfigStore(), version: 83 })
const platforms = ['pc', 'mobile']
const mapOf = (p, platform) => p.platformMaps[platform].flashpoint
const phase = (items, stage = 'S4') => items.filter(item => item.stageId === stage)
const prefix = 'flashpoint_S4:'
const fields = ['zones', 'objectives', 'spawns', 'props']

for (const profile of defaults.profiles) for (const platform of platforms) {
  const mode = profile.id
  test(`Flashpoint ${mode}/${platform}: S4 owns its zones, C1/C2 and all four deployment entrances`, () => {
    const config = mapOf(profile, platform)
    assert.deepEqual(config.stages.map(s => s.id), ['S1', 'S2', 'S3', 'S4'])
    assert.match(config.stages[3].label, /大事件后/)
    const ids = fields.flatMap(field => config[field].map(p => p.uid))
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(phase(config.props).length, 0) // No duplicate map-wide props.
    for (const field of fields) {
      const original = phase(config[field], 'S3')
      const event = phase(config[field])
      assert.deepEqual(event.map(p => p.uid), original.map(p => prefix + p.uid))
      for (const [i, item] of event.entries()) {
        assert.notEqual(item, original[i])
        for (const value of ['points', 'deployVehicles', 'vehicleCategories']) {
          if (!item[value]) continue
          assert.deepEqual(item[value], original[i][value])
          assert.notEqual(item[value], original[i][value])
          if (item[value].length && typeof item[value][0] === 'object') assert.notEqual(item[value][0], original[i][value][0])
        }
      }
    }
    for (const point of phase(config.objectives)) {
      const zone = phase(config.zones).find(z => z.uid === point.captureZoneUid)
      assert.equal(zone.role, 'capture')
      assert.equal(zone.objectiveUid, point.uid)
    }
    const { map, issues } = api.buildRuntimeModeData(profile, platform, 'flashpoint')
    assert.deepEqual(issues, [])
    const [, , s3, s4] = map.stages
    assert.deepEqual(s4.points.map(p => p.icon), ['q_jd_c1', 'q_jd_c2'])
    assert.deepEqual(s4.zone.latlngs, s3.zone.latlngs)
    for (const key of ['points', 'attackBaseZone', 'defenseBaseZone', 'attackSpawns', 'defenseSpawns']) {
      assert.deepEqual(s4[key], s3[key])
      assert.notEqual(s4[key], s3[key])
    }
    assert.equal(s4.spawns.length, 4)
    for (const side of ['attack', 'defense']) {
      const cards = map.deploy.S4[side]
      assert.equal(cards.length, 2)
      assert.deepEqual(cards, map.deploy.S3[side].map(old => ({ ...old, spawnUid: prefix + old.spawnUid })))
      for (const card of cards) {
        assert.ok(s4.spawns.some(s => s.uid === card.spawnUid && s.side === side))
        assert.equal(card.clientSpawner.platform, platform)
        assert.equal(card.clientSpawner.mapId, mode === 'attack-defense' ? 75 : 603)
      }
    }
    assert.deepEqual(map.vehicleRefreshRules, [])
    assert.deepEqual(map.vehicleRefreshPoints, [])
    for (const point of s4.points) {
      const areas = objective('flashpoint', platform, mode, 'S4', point)
      assert.deepEqual(areas, objective('flashpoint', platform, mode, 'S3', point))
      if (platform === 'pc') assert.equal(areas.groups.length, 4)
      else assert.equal(areas, null)
      assert.equal(objective('flashpoint', platform, mode, 'S4', { ...point, lat: point.lat + 1 }), null)
    }
    for (const spawn of s4.spawns) {
      const source = s3.spawns.find(s => prefix + s.uid === spawn.uid)
      const areas = base('flashpoint', platform, mode, 'S4', spawn)
      assert.deepEqual(areas, base('flashpoint', platform, mode, 'S3', source))
      if (platform === 'pc') assert.ok(areas.areas.length)
      else assert.equal(areas, null)
      assert.equal(base('flashpoint', platform, mode, 'S4', source), null)
      assert.equal(base('flashpoint', platform, mode, 'S4', { ...spawn, uid: source.uid }), null)
      assert.equal(base('flashpoint', platform, mode, 'S4', { ...spawn, lng: spawn.lng + 1 }), null)
    }
  })
}

test('live S3 and S4 deployments switch independently and export only the requested stage', async () => {
  const ts = require('typescript')
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/App.tsx'),'utf8')
  const source = ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const blocks = []
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && ['buildStageTargetRoster','resolveStageTargetBucket','normalizeObjectivesForStageChange'].includes(node.name?.text))
      blocks.push(node.getText(source))
    if (ts.isVariableDeclaration(node) && ['handleSelectModeStage','handleExportTactical'].includes(node.name.getText(source)))
      blocks.push('const '+node.name.text+' = '+node.initializer.arguments[0].getText(source))
    ts.forEachChild(node,visit)
  }
  visit(source)
  const js = ts.transpileModule(blocks.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
  const storage = load('src/utils/storage.ts')
  const profile = defaults.profiles.find(p=>p.id==='winner-takes-all')
  const runtime = api.buildRuntimeModeData(profile,'pc','flashpoint').map
  const state = storage.createEmptyMapState()
  state.teams.attack.push({uid:'s3-team'})
  const context = {
    ...storage, ...load('src/utils/objectiveStates.ts'), activeModeMap:mapOf(profile,'pc'),activeOfficialModeMap:runtime,
    activeModeStageId:'S3', modeStageKey:'key', activeTacticalContextKey:'key', activeTacticalContextKeyRef:{current:'key'},
    mapsRef:{current:{key:state}}, setMaps(fn){context.mapsRef.current=fn(context.mapsRef.current)},
    setModeStageSelection(fn){context.activeModeStageId=fn({}).key},setSelectedPoint(){},setDeployTarget(){},
    config:{name:'临界点'},view:'attack',ui:{layers:{}},mapFlight:null,isBeginnerDemo:true,emptyGeoJson:()=>({}),
    buildTacticalHtml: async payload => payload.teams.map(t=>t.uid).join('/'),
  }
  const {select,send} = require('node:vm').runInNewContext(js+'\n;({select:handleSelectModeStage,send:handleExportTactical})',context)
  const exported = async id => (await send('current',id,1)).html
  assert.equal(await exported('S4'),'')
  select('S4')
  assert.equal(context.mapsRef.current.key.teams.attack.length,0)
  context.mapsRef.current.key.teams.attack.push({uid:'s4-team'})
  select('S3')
  assert.equal(context.mapsRef.current.key.teams.attack[0].uid,'s3-team')
  assert.equal(await exported('S4'),'s4-team')
  select('S4')
  assert.equal(context.mapsRef.current.key.teams.attack[0].uid,'s4-team')
  assert.equal(await exported('S3'),'s3-team')
})

test('v83 migration copies each edited S3 once, preserving deletions, stage props and per-mode/platform edits', () => {
  const old = v83()
  let serial = 0
  for (const p of old.profiles) for (const platform of platforms) {
    const m = mapOf(p, platform)
    assert.equal(m.stages.length, 3)
    phase(m.objectives, 'S3')[0].note = p.id + '/' + platform
    phase(m.zones, 'S3')[0].points[0][0] = -100 - ++serial
    const spawn = phase(m.spawns, 'S3').find(s => s.deployVehicles.length)
    spawn.deployVehicles.pop()
    spawn.deployVehicles[0].cd = 700 + serial
    m.props.push({uid:'my-prop', stageId:'S3', name:'固定弹药箱', icon:'q_gddyx', lat:-115, lng:170, verification:'draft'})
  }
  writes = 0
  data.set(api.MODE_CONFIG_STORAGE_KEY, JSON.stringify(old))
  const migrated = api.loadModeConfigStore()
  assert.equal(migrated.version, 84)
  assert.equal(writes, 1)
  assert.deepEqual(api.loadModeConfigStore(), migrated)
  assert.equal(writes, 1)
  data.clear()
  const configs = migrated.profiles.flatMap(p => platforms.map(platform => mapOf(p, platform)))
  assert.equal(new Set(configs.map(m => phase(m.zones)[0].points)).size, 4)
  for (const [i, m] of configs.entries()) {
    assert.equal(phase(m.objectives)[0].note, phase(m.objectives, 'S3')[0].note)
    assert.equal(phase(m.zones)[0].points[0][0], -101 - i)
    const cards = stage => phase(m.spawns, stage).find(s => s.deployVehicles.length).deployVehicles
    assert.equal(cards('S4').length, 1)
    assert.equal(cards('S4')[0].cd, 701 + i)
    assert.equal(phase(m.props)[0].uid, prefix + 'my-prop')
    cards('S4')[0].deployPositions[0][0] = -5
    phase(m.zones)[0].points[0][0] = -5
    assert.notEqual(cards('S3')[0].deployPositions[0][0], -5)
    assert.equal(phase(m.zones, 'S3')[0].points[0][0], -101 - i)
    m.props = m.props.filter(p => p.stageId !== 'S4')
  }
  assert.deepEqual(api.normalizeModeConfigStore(migrated), migrated)
})

test('migration respects an existing S4, custom profiles, a missing S3 and deliberate S4 deletion', () => {
  const old = v83()
  old.profiles.push({ ...structuredClone(old.profiles[0]), id:'custom' })
  const pc = mapOf(old.profiles[0], 'pc')
  pc.stages.push({ id:'S4', label:'我的第四阶段' })
  const mobile = mapOf(old.profiles[0], 'mobile')
  mobile.stages.pop()
  for (const key of fields) mobile[key] = mobile[key].filter(p => p.stageId !== 'S3')
  const before = structuredClone(old)
  const next = api.normalizeModeConfigStore(old)
  assert.deepEqual(old, before)
  const preserved = mapOf(next.profiles[0], 'pc')
  assert.equal(preserved.stages.at(-1).label, '我的第四阶段')
  for (const key of fields) assert.deepEqual(phase(preserved[key]), [])
  assert.equal(mapOf(next.profiles[0], 'mobile').stages.length, 2)
  for (const platform of platforms) assert.equal(mapOf(next.profiles.at(-1), platform).stages.length, 3)
  preserved.stages.pop()
  assert.equal(mapOf(api.normalizeModeConfigStore(next).profiles[0], 'pc').stages.length, 3)
})
