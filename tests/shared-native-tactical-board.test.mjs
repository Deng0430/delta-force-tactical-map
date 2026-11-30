import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
function loadApp(app) {
  const appRoot = path.join(root, 'apps', app)
  const require = createRequire(path.join(appRoot, 'package.json'))
  const load = require('./scripts/lib/load-config-module.cjs').createConfigLoader(appRoot)
  const storage = load('src/utils/storage.ts')
  const { MAP_BY_ID } = load('src/config/maps.ts')
  const { stagesForPlatform } = load('src/config/gameDataPlatform.ts')
  const core = load('../../packages/core/src/native-tactical-board.ts')
  const history = load('../../packages/core/src/tactical-history.ts')
  const resolve = ({ gameDataPlatform, mapId, modeId }) => {
    if (!Object.hasOwn(MAP_BY_ID, mapId) || modeId !== 'attack-defense') return undefined
    return { mapName: MAP_BY_ID[mapId].name, modeName: '攻防模式', stageIds: (stagesForPlatform(gameDataPlatform)[mapId] ?? []).map(stage => stage.id) }
  }
  return { app, storage, resolve, history, ...core }
}
const flat = loadApp('2d')
const spatial = loadApp('3d')
const context = { gameDataPlatform: 'pc', modeId: 'attack-defense', mapId: 'trench' }
const mobile = { ...context, gameDataPlatform: 'mobile' }
const imageA = 'data:image/png;base64,QUFB'
const imageB = 'data:image/png;base64,QkJC'
const drawing = (label, uid = 'shape') => JSON.stringify({ type: 'FeatureCollection', features: [{
  type: 'Feature', properties: { uid, type: 'text', text: label }, geometry: { type: 'Point', coordinates: [80, -130] },
}] })

function frame(storage, label) {
  const map = storage.createEmptyMapState()
  map.drawings.attack = drawing(label)
  map.drawings.defense = drawing(label + '-defense')
  map.vehicles.attack = [{ uid: 'tank', name: '主战坦克', lat: -130, lng: 80, side: 'attack', team: 'B', rotation: 60 }]
  map.buildings.attack = [{ uid: 'gun', name: '固定机枪', kind: 'fixed-machine-gun', lat: -120, lng: 90 }]
  map.operators.attack = [{ uid: 'op', name: '干员', lat: null, lng: null }]
  map.teams.attack = [{ uid: 'team', name: 'A队', lat: -130, lng: 90 }]
  map.connections.attack = [{ id: 'link', operatorAId: 'a', operatorBId: 'b' }]
  map.routes.attack = [{ uid: 'route', team: 'B', anchorMode: 'vehicle', anchorVehicleUid: 'tank', waypoints: [[-130, 80], [-120, 90]] }]
  map.fieldSupports.attack = [{ uid: 'support', lat: -110, lng: 120, radius: 40 }]
  map.skillActions = [{ uid: 'skill', side: 'attack', geometry: { type: 'line', points: [[-130, 80], [-120, 90]] } }]
  return map
}
function outgoing(app) {
  const { storage } = app
  const origin = frame(storage, '导出前未写入桶的画笔')
  origin.wargame.round = 3
  origin.wargame.stageNotes = { S1: '上一阶段', S2: '下一阶段 ![照片](note-image:id)', S3: '还没部署过的阶段' }
  origin.wargame.noteImages = { id: imageA, unused: imageB }
  origin.wargame.battleContext.tickets.attack = 180
  origin.wargame.battleContext.matchTimeSeconds = 300
  origin.wargame.usedVehicleRefreshRuleIds.attack = ['already-deployed']
  const saved = [
    storage.snapshotTacticalBucket(frame(storage, '导出阶段第一回合'), 'S2', 1),
    storage.snapshotTacticalBucket(frame(storage, '存档中的旧画笔'), 'S2', 3),
    storage.snapshotTacticalBucket(frame(storage, '来自发送方第一阶段'), 'S1', 1),
  ]
  origin.tacticalBuckets = { activeKey: 'S2:R3', buckets: Object.fromEntries(saved.map(it => [it.key, it])) }
  return origin
}
function incoming(app) {
  const { storage } = app
  const retained = frame(storage, '本地画笔')
  const saved = [
    storage.snapshotTacticalBucket(frame(storage, '本地第二阶段第2回合'), 'S2', 2),
    storage.snapshotTacticalBucket(frame(storage, '本地第二阶段第3回合'), 'S2', 3),
    storage.snapshotTacticalBucket(frame(storage, '本地第一阶段'), 'S1', 1),
  ]
  retained.tacticalBuckets = { activeKey: 'S1:R1', buckets: Object.fromEntries(saved.map(it => [it.key, it])) }
  retained.wargame.stageNotes = { S1: '本地第一阶段 ![照片](note-image:id)', S2: '本地第二阶段备注' }
  retained.wargame.noteImages = { id: imageB }
  retained.wargame.battleContext.tickets.attack = 220
  return retained
}
const scopeSource = (scope, identity = context) => ({ ...identity, mapName: '堑壕战', stageId: 'S2', view: 'defense', scope })
function prepare(receiver, content) {
  const result = receiver.prepareNativeTacticalImport(content, { gameDataPlatform: 'mobile', modeId: 'attack-defense' }, receiver.resolve, receiver.storage)
  assert.equal(result.ok, true, result.message)
  return result.board
}

for (const [source, dest, identity] of [[flat, spatial, context], [spatial, flat, mobile]]) {
  for (const scope of ['current', 'stage', 'all']) {
    test(`${source.app} → ${dest.app}: native ${scope} exports the live round and restores exactly its scope`, () => {
      const orig = outgoing(source)
      const local = incoming(dest)
      const origBefore = structuredClone(orig), localBefore = structuredClone(local)
      const bundle = source.exportNativeTacticalBoard(orig, scopeSource(scope, identity), source.storage)
      const payload = JSON.parse(bundle.content)
      const exportedKeys = scope === 'current' ? ['S2:R3'] : scope === 'stage' ? ['S2:R1', 'S2:R3'] : ['S1:R1', 'S2:R1', 'S2:R3']
      assert.equal(payload.version, 2)
      assert.match(bundle.filename, /\.dfboard$/)
      assert.deepEqual(Object.keys(payload.mapState.tacticalBuckets.buckets).sort(), exportedKeys)
      assert.equal(payload.mapState.tacticalBuckets.activeKey, 'S2:R3')
      assert.deepEqual(payload.mapState.wargame.noteImages, { id: imageA }, 'do not export unrelated note attachments')
      assert.equal(payload.mapState.wargame.battleContext.tickets.attack, scope === 'all' ? 180 : null)
      const board = prepare(dest, bundle.content)
      assert.deepEqual(board.context, identity)
      assert.equal(board.stageIndex, 1)
      assert.equal(board.view, 'defense')
      const restored = dest.applyNativeTacticalImport(local, board, dest.storage)
      assert.deepEqual(orig, origBefore)
      assert.deepEqual(local, localBefore)
      const archive = restored.tacticalBuckets
      assert.equal(restored.drawings.attack, orig.drawings.attack)
      assert.equal(restored.drawings.defense, orig.drawings.defense)
      assert.equal(restored.vehicles.attack[0].rotation, 60)
      assert.equal(restored.buildings.attack[0].uid, 'gun')
      assert.equal(restored.operators.attack[0].lat, null)
      assert.equal(restored.teams.attack[0].uid, 'team')
      assert.equal(restored.connections.attack[0].id, 'link')
      assert.equal(restored.routes.attack[0].anchorVehicleUid, 'tank')
      assert.equal(restored.fieldSupports.attack[0].radius, 40)
      assert.deepEqual(restored.skillActions, orig.skillActions)
      assert.equal(archive.activeKey, 'S2:R3')
      assert.equal(restored.wargame.round, 3)
      if (scope === 'all') {
        assert.deepEqual(Object.keys(archive.buckets).sort(), exportedKeys)
        assert.equal(restored.wargame.battleContext.matchTimeSeconds, 300)
        assert.deepEqual(restored.wargame.usedVehicleRefreshRuleIds.attack, ['already-deployed'])
        assert.deepEqual(restored.wargame.stageNotes, orig.wargame.stageNotes)
      } else {
        assert.equal(archive.buckets['S1:R1'], local.tacticalBuckets.buckets['S1:R1'])
        assert.equal(archive.buckets['S2:R2'], local.tacticalBuckets.buckets['S2:R2'])
        assert.equal(restored.wargame.battleContext.tickets.attack, 220)
        assert.equal(restored.wargame.stageNotes.S1, local.wargame.stageNotes.S1)
        assert.equal(restored.wargame.noteImages.id, imageB)
        if (scope === 'stage') {
          assert.equal(restored.wargame.stageNotes.S2, '下一阶段 ![照片](note-image:id-dfboard-1)')
          assert.equal(restored.wargame.noteImages['id-dfboard-1'], imageA)
        } else {
          assert.equal(archive.buckets['S2:R1'], undefined)
          assert.equal(restored.wargame.stageNotes.S2, '本地第二阶段备注')
        }
      }
    })
  }
}

test('partial scopes ignore well-formed stray stages/rounds even when the file is edited', () => {
  const full = flat.exportNativeTacticalBoard(outgoing(flat), scopeSource('all'), flat.storage)
  for (const scope of ['current', 'stage']) {
    const payload = JSON.parse(full.content)
    payload.scope = scope
    // Both stages and two rounds of the intended stage are still present in the raw file.
    const plan = prepare(spatial, JSON.stringify(payload))
    const local = incoming(spatial)
    const result = spatial.applyNativeTacticalImport(local, plan, spatial.storage)
    assert.equal(result.tacticalBuckets.buckets['S1:R1'], local.tacticalBuckets.buckets['S1:R1'])
    assert.equal(result.tacticalBuckets.buckets['S2:R2'], local.tacticalBuckets.buckets['S2:R2'])
    assert.equal(Object.hasOwn(result.tacticalBuckets.buckets, 'S2:R1'), scope === 'stage')
    assert.equal(result.wargame.stageNotes.S1, local.wargame.stageNotes.S1)
    assert.equal(result.wargame.battleContext.tickets.attack, 220)
  }
})

test('legitimate v1 files keep the recipient data platform/mode and restore legacy buckets', () => {
  const bundle = flat.exportNativeTacticalBoard(outgoing(flat), scopeSource('stage'), flat.storage)
  const payload = JSON.parse(bundle.content)
  payload.version = 1
  delete payload.gameDataPlatform
  delete payload.modeId
  const board = prepare(spatial, JSON.stringify(payload))
  assert.deepEqual(board.context, mobile)
  assert.equal(board.activeBucket.key, 'S2:R3')
  assert.deepEqual(Object.keys(board.buckets), ['S2:R1', 'S2:R3'])

  // Early saved snapshots did not always contain an archive.
  const legacy = frame(flat.storage, '旧版图案')
  delete legacy.tacticalBuckets
  delete legacy.buildings
  delete legacy.fieldSupports
  delete legacy.skillActions
  legacy.vehicles = legacy.vehicles.attack
  legacy.wargame.notesMarkdown = '旧版备注'
  legacy.drawings.attack = drawing('无旧 uid').replace(/"uid":"shape",/, '')
  payload.mapState = legacy
  delete payload.scope
  const old = prepare(spatial, JSON.stringify(payload))
  assert.equal(old.activeBucket.key, 'S1:R1')
  assert.equal(old.activeBucket.vehicles.attack[0].uid, 'tank')
  assert.match(JSON.parse(old.activeBucket.drawings.attack).features[0].properties.uid, /^drawing_/)
  assert.equal(old.notes.stageNotes.S1, '旧版备注')
})

test('invalid v2 scope, identities or data do not produce an import plan', () => {
  const bundle = flat.exportNativeTacticalBoard(outgoing(flat), scopeSource('current'), flat.storage)
  const invalid = [
    p => { p.scope = 'bogus' },
    p => { delete p.scope },
    p => { p.gameDataPlatform = 'laptop' },
    p => { delete p.modeId },
    p => { p.mapId = 'constructor' },
    p => { p.modeId = 'missing' },
    p => { p.mapState.tacticalBuckets.activeKey = 'S1:R1' },
    p => { p.mapState.tacticalBuckets.buckets['S2:R3'].round = -1 },
    p => { p.mapState.tacticalBuckets.buckets['S2:R3'].drawings.attack = 'not GeoJSON' },
    p => { p.mapState.tacticalBuckets.buckets['S2:R3'].drawings.attack = drawing('坏坐标').replace('[80,-130]', '[null,-130]') },
    p => { p.mapState.tacticalBuckets.buckets['S2:R3'].vehicles.attack = [null] },
    p => { p.mapState.tacticalBuckets.buckets.duplicate = p.mapState.tacticalBuckets.buckets['S2:R3'] },
    p => {
      p.mapState.tacticalBuckets.buckets['S2:R3'].stageId = 'Not-installed'
      p.mapState.tacticalBuckets.activeKey = 'Not-installed:R3'
    },
  ]
  const decode = content => flat.prepareNativeTacticalImport(content, context, flat.resolve, flat.storage)
  for (const change of invalid) {
    const payload = JSON.parse(bundle.content)
    change(payload)
    assert.equal(decode(JSON.stringify(payload)).ok, false, String(change))
  }
  for (const invalidJson of ['null', '[]', '{', '{}']) assert.equal(decode(invalidJson).ok, false)
})

test('the shared decoder preserves v17 names and UI data, and reads legacy selectors only when needed', () => {
  for (const { storage } of [flat, spatial]) {
    assert.equal(storage.APP_STORAGE_KEY, 'deltaforce-tactical-map-v1')
    assert.equal(storage.APP_STORAGE_VERSION, 17)
    const active = storage.tacticalContextKey('pc', '自定义:测试', 'trench')
    const map = frame(storage, '测试')
    const ui = { layers: { points: false }, appSpecificPreference: 'leave alone' }
    const current = { version: 17, maps: { [active]: map }, progress: { [active]: 0 }, plans: [], ui }
    const decoded = storage.tacticalStorage.decodePersistedState(JSON.stringify(current), () => assert.fail('no legacy reads needed'))
    assert.deepEqual(decoded.ui, ui)
    assert.equal(decoded.maps[active].drawings.attack, map.drawings.attack)
    const old = { ...current, version: 7, maps: { trench: { ...map, vehicles: map.vehicles.attack, tacticalBuckets: undefined } },
      progress: { trench: 2 }, plans: [{ id: 'old', mapId: 'trench', view: 'attack' }] }
    let reads = 0
    const upgraded = storage.tacticalStorage.decodePersistedState(JSON.stringify(old), () => {
      reads++
      return { gameDataPlatform: 'mobile', modeId: 'winner-takes-all' }
    })
    const key = storage.tacticalContextKey('mobile', 'winner-takes-all', 'trench')
    assert.equal(reads, 1)
    assert.equal(upgraded.version, 17)
    assert.deepEqual(Object.keys(upgraded.maps), [key])
    assert.equal(upgraded.progress[key], 2)
    assert.equal(upgraded.maps[key].tacticalBuckets.buckets['S1:R1'].vehicles.attack[0].uid, 'tank')
    assert.equal(upgraded.plans[0].modeId, 'winner-takes-all')
    assert.equal(upgraded.plans[0].gameDataPlatform, 'mobile')
  }
})

test('a full-board replacement invalidates only the exact target context history', () => {
  const { tacticalHistoryKey, discardTacticalContextHistory } = flat.history
  const target = 'pc:quoted "mode":trench'
  const unused = { undo: [], redo: [] }
  const keys = [
    tacticalHistoryKey(target, 'S1', 1, 'attack'),
    tacticalHistoryKey(target, 'S2', 3, 'defense'),
    tacticalHistoryKey(target + ':other', 'S2', 3, 'defense'),
    tacticalHistoryKey('mobile:quoted "mode":trench', 'S2', 3, 'defense'),
  ]
  const history = new Map(keys.map(key => [key, unused]))
  discardTacticalContextHistory(history, target)
  assert.deepEqual([...history.keys()], keys.slice(2))
})
