const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const load = createConfigLoader()
const infantry = load('src/config/infantrySpawnAreas.ts')
const { infantrySpawnAreasForObjective: objective, infantrySpawnAreasForBase: base, visibleInfantrySpawnGroups: visible } = infantry
const { loadModeConfigStore, normalizeModeConfigStore, buildRuntimeModeData, modeMapsForPlatform } = load('src/utils/modeConfigStorage.ts')
const { maps } = load('src/config/pcOrdinaryAttackDefenseInfantry.json')
const mode = 'attack-defense'
const platform = 'pc'

const editorFile = path.resolve(__dirname, '../src/components/ModeEditorInfantryPreview.tsx')
const editorCode = ts.transpileModule(fs.readFileSync(editorFile, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const editorModule = { exports: {} }
const editorDeps = {
  'react-leaflet': { Pane: 'pane', Polygon: 'polygon' },
  '../config/infantrySpawnAreas': infantry,
  '../utils/infantrySpawnSymbol': load('src/utils/infantrySpawnSymbol.ts'),
}
vm.runInThisContext(`(function(module, exports, require) {\n${editorCode}\n})`, { filename: editorFile })(
  editorModule, editorModule.exports, (name) => editorDeps[name] ?? require(name),
)
const { readModeEditorInfantryReference: readEditor, default: EditorPreview } = editorModule.exports

const priorStorage = globalThis.localStorage
let profile
try {
  globalThis.localStorage = { getItem: () => null }
  profile = normalizeModeConfigStore(loadModeConfigStore()).profiles.find((p) => p.id === mode)
} finally {
  if (priorStorage === undefined) delete globalThis.localStorage
  else globalThis.localStorage = priorStorage
}
const editorMaps = modeMapsForPlatform(profile, platform)

for (const [mapId, logicalMapId, objectives, bases, areas] of [
  ['flashpoint', 75, 5, 11, 89], ['ember', 33, 6, 18, 152],
  ['stormeye', 302, 7, 26, 137], ['trench', 107, 7, 16, 202],
]) {
  const data = maps[mapId]
  const config = editorMaps[mapId]
  const { map, issues } = buildRuntimeModeData(profile, platform, mapId)
  const byArea = new Map(data.areas.map((area) => [area.id, area]))

  test(`${mapId}: native PC ordinary snapshot has valid and fully accounted-for region references`, () => {
    assert.equal(data.mapId, mapId)
    assert.equal(data.logicalMapId, logicalMapId)
    assert.equal(data.platform, platform)
    assert.deepEqual(data.modeIds, [mode])
    assert.equal(data.mapBindingVerified, true)
    assert.equal(data.stateMappingVerified, false)
    assert.equal(data.objectives.length, objectives)
    assert.equal(data.bases.length, bases)
    assert.equal(data.areas.length, areas)
    assert.equal(byArea.size, areas)
    assert.equal(new Set(data.bases.map((b) => b.spawnUid)).size, bases)
    for (const { points } of data.areas) {
      assert.ok(points.length >= 3)
      assert.ok(points.every((p) => p.length === 2 && p.every(Number.isFinite)))
      assert.notEqual(points.reduce((sum, [lat, lng], i) => {
        const [nextLat, nextLng] = points[(i + 1) % points.length]
        return sum + lat * nextLng - nextLat * lng
      }, 0), 0)
    }
    const allReferences = new Set()
    for (const { areaIds, unresolvedAreaIds } of [...data.objectives.flatMap((p) => p.groups), ...data.bases]) {
      assert.equal(new Set(areaIds).size, areaIds.length)
      for (const id of areaIds) {
        assert.ok(byArea.has(id), id)
        allReferences.add(id)
      }
      for (const id of unresolvedAreaIds) assert.ok(!byArea.has(id), id)
    }
    assert.equal(allReferences.size, areas)
  })

  test(`${mapId}: all candidates bind both the actual PC ordinary runtime and the read-only mode editor`, () => {
    assert.deepEqual(issues, [])
    assert.equal(map.stages.flatMap((stage) => stage.points).length, objectives + (mapId === 'flashpoint' ? 2 : 0))
    assert.equal(map.stages.flatMap((stage) => stage.spawns).length, bases + (mapId === 'flashpoint' ? 4 : 0))
    const before = structuredClone(config)
    for (const stage of map.stages) {
      const event = mapId === 'flashpoint' && stage.id === 'S4'
      const sourceStage = event ? 'S3' : stage.id
      for (const point of stage.points) {
        const key = `${stage.id}/${point.icon}`
        const source = data.objectives.find((source) => source.stageId === sourceStage && source.icon === point.icon)
        assert.ok(source, key)
        const candidate = objective(mapId, platform, mode, stage.id, point)
        assert.deepEqual(candidate, { id: source.id, groups: source.groups.map((group) => ({
          side: group.side, kind: group.kind, areas: group.areaIds.map((id) => byArea.get(id)), unresolvedCount: group.unresolvedAreaIds.length,
        })) }, key)
        assert.deepEqual(candidate.groups.map(({ side, kind }) => [side, kind]),
          [['attack', 'inner'], ['attack', 'outer'], ['defense', 'inner'], ['defense', 'outer']])
        assert.deepEqual(source.marker, [point.lat, point.lng])
        const selected = config.objectives.find((p) => p.stageId === stage.id && p.icon === point.icon)
        assert.ok(selected, key)
        const result = readEditor(config, platform, mode, stage.id, { kind: 'objective', uid: selected.uid })
        assert.deepEqual(result.groups, candidate.groups)
        assert.match(result.status, /据点候选区.*只读/)
        assert.deepEqual(visible(candidate, { expanded: false, side: 'attack', inner: true, outer: true }), [])
        assert.deepEqual(visible(candidate, { expanded: true, side: 'defense', inner: false, outer: true }), [candidate.groups[3]])
        const layer = EditorPreview({ groups: result.groups, view: 'attack' })
        assert.equal(layer.props.children.length, source.groups.reduce((n, g) => n + g.areaIds.length, 0))
        assert.ok(layer.props.children.every((polygon) => polygon.props.interactive === false))
      }
      for (const spawn of stage.spawns) {
        const key = `${stage.id}/${spawn.uid}`
        const source = data.bases.find((source) => source.stageId === sourceStage &&
          (event ? 'flashpoint_S4:' + source.spawnUid : source.spawnUid) === spawn.uid)
        assert.ok(source, key)
        const candidate = base(mapId, platform, mode, stage.id, spawn)
        assert.deepEqual(candidate, { sourceHubActor: source.sourceHubActor, side: source.side,
          areas: source.areaIds.map((id) => byArea.get(id)), unresolvedCount: source.unresolvedAreaIds.length,
          footSoldierDisabled: source.footSoldierDisabled }, key)
        assert.deepEqual(source.marker, [spawn.lat, spawn.lng])
        const result = readEditor(config, platform, mode, stage.id, { kind: 'spawn', uid: spawn.uid })
        if (candidate.footSoldierDisabled) {
          assert.deepEqual(candidate.areas, [])
          assert.deepEqual(result, { groups: [], status: '此入口仅部署载具' })
        } else {
          assert.deepEqual(result.groups, [{ side: spawn.side, kind: 'inner', areas: candidate.areas,
            unresolvedCount: candidate.unresolvedCount }])
          assert.match(result.status, /基地候选区.*只读/)
        }
      }
    }
    assert.deepEqual(config, before)
  })

  test(`${mapId}: moved markers, wrong stage/icon/UID aliases, mobile and custom modes do not borrow candidates`, () => {
    const [stage, otherStage] = map.stages
    const [point] = stage.points
    const [spawn] = stage.spawns
    const selected = config.objectives.find((p) => p.stageId === stage.id && p.icon === point.icon)
    const objectiveSelection = { kind: 'objective', uid: selected.uid }
    const spawnSelection = { kind: 'spawn', uid: spawn.uid }
    for (const [targetPlatform, modeId] of [['mobile', mode], ['pc', 'custom']]) {
      assert.equal(objective(mapId, targetPlatform, modeId, stage.id, point), null)
      assert.equal(base(mapId, targetPlatform, modeId, stage.id, spawn), null)
      assert.deepEqual(readEditor(config, targetPlatform, modeId, stage.id, objectiveSelection).groups, [])
      assert.deepEqual(readEditor(config, targetPlatform, modeId, stage.id, spawnSelection).groups, [])
    }
    assert.equal(objective(mapId, platform, mode, otherStage.id, point), null)
    assert.equal(objective(mapId, platform, mode, stage.id, { ...point, icon: 'q_jd_c1' }), null)
    assert.equal(objective(mapId, platform, mode, stage.id, { ...point, lat: point.lat + 1 }), null)
    assert.equal(base(mapId, platform, mode, otherStage.id, spawn), null)
    assert.equal(base(mapId, platform, mode, stage.id, { ...spawn, stageId: otherStage.id }), null)
    assert.equal(base(mapId, platform, mode, stage.id, { ...spawn, uid: 'uid-alias' }), null)
    assert.equal(base(mapId, platform, mode, stage.id, { ...spawn, side: spawn.side === 'attack' ? 'defense' : 'attack' }), null)
    assert.equal(base(mapId, platform, mode, stage.id, { ...spawn, lng: spawn.lng + 1 }), null)
    assert.deepEqual(readEditor(config, platform, mode, otherStage.id, objectiveSelection).groups, [])
    assert.deepEqual(readEditor(config, platform, mode, otherStage.id, spawnSelection).groups, [])
  })
}

test('Flashpoint C1 binds the exact C1 marker, not the former C icon alias', () => {
  const s3 = editorMaps.flashpoint.objectives.find((p) => p.stageId === 'S3' && p.icon === 'q_jd_c1')
  assert.equal(objective('flashpoint', platform, mode, 'S3', s3).id, 'Objective_S3A2')
  assert.equal(objective('flashpoint', platform, mode, 'S3', { ...s3, icon: 'q_jd_c' }), null)
})

test('Ember S4 C1 warehouse stays unresolved; duplicate defense labels do not merge hubs', () => {
  const config = editorMaps.ember
  const c1 = config.spawns.find((s) => s.stageId === 'S4' && s.name === 'C1大仓')
  assert.deepEqual(base('ember', platform, mode, 'S4', c1), {
    side: 'attack', sourceHubActor: '', areas: [], unresolvedCount: 1, footSoldierDisabled: false,
  })
  const result = readEditor(config, platform, mode, 'S4', { kind: 'spawn', uid: c1.uid })
  assert.match(result.status, /0 处基地候选区，1 处未解析/)
  assert.equal(EditorPreview({ groups: result.groups, view: 'attack' }).props.children.length, 0)
  const defense = config.spawns.filter((s) => s.stageId === 'S4' && s.side === 'defense')
  assert.equal(defense.length, 2)
  assert.equal(defense[0].name, defense[1].name)
  const matches = defense.map((spawn) => base('ember', platform, mode, 'S4', spawn))
  assert.deepEqual(matches.map((match) => match.sourceHubActor), ['S3_Defend_Hub', 'S3_Defend_Hub2'])
  assert.notDeepEqual(matches[0].areas, matches[1].areas)
})

test('Stormeye keeps two native vehicle-only hubs and does not invent dangling defender regions', () => {
  const config = editorMaps.stormeye
  assert.deepEqual(maps.stormeye.objectives.flatMap((p) => p.groups.flatMap((g) => g.unresolvedAreaIds)),
    ['Spawn_S4D1_Defend_Out3', 'Spawn_S5E1_Defend_Out6'])
  for (const stageId of ['S3', 'S5']) {
    const restricted = config.spawns.filter((spawn) => spawn.stageId === stageId
      && base('stormeye', platform, mode, stageId, spawn)?.footSoldierDisabled)
    assert.equal(restricted.length, 1)
    const { groups } = readEditor(config, platform, mode, stageId, { kind: 'spawn', uid: restricted[0].uid })
    assert.deepEqual(groups, [])
  }
})
