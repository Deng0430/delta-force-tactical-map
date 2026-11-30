import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const shared = '../../packages/core/src/'
function withApp(app) {
  const appRoot = path.resolve(import.meta.dirname, '..', 'apps', app)
  const require = createRequire(path.join(appRoot, 'package.json'))
  const load = require('./scripts/lib/load-config-module.cjs').createConfigLoader(appRoot, { leaflet: {} })
  const storage = load('src/utils/storage.ts')
  return {
    storage,
    edit: load(shared + 'tactical-edits.ts'),
    history: load(shared + 'tactical-history.ts'),
    position: load(shared + 'tactical-route-positions.ts'),
    round: load(shared + 'tactical-rounds.ts'),
    read: Object.fromEntries(['vehicles', 'buildings', 'operators', 'connections', 'teams', 'routes', 'fieldSupports']
      .map(name => [name, storage[name + 'BucketOf']])),
  }
}

const route = (uid, patch) => ({
  uid, side: 'attack', team: 'A', teamMarkerUid: '', name: uid, anchorMode: 'free',
  orderType: 'move', status: 'planned', color: '#123456', lineStyle: 'dashed', geometryType: 'curve',
  opacity: .9, strokeWidth: 4, waypoints: [[-10, 20], [-15, 25], [-30, 70]],
  operatorIds: [], vehicleIds: [], createdAt: 1, ...patch,
})
const branch = (uid, parent, index) => route(uid, { anchorMode: 'branch', branchFromRouteUid: parent, branchFromWaypointIndex: index })
const target = (kind, uid) => ({ kind, uid, label: uid })
const terrainDrawing = (lng, lat) => JSON.stringify({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: { uid: 'note', type: 'text' } }],
})

for (const app of ['2d', '3d']) {
  test(app + ': lasso drag skips unknown positions and commits from its original snapshot', () => {
    const { edit } = withApp(app)
    const positions = { known: [-40, 80], origin: [0, 0], invalid: [NaN, 42] }
    const snapshot = edit.snapshotTacticalPositions(['known', 'origin', 'invalid', 'missing'], positions)
    positions.known[0] = -90
    positions.missing = [-50, 50]
    assert.deepEqual(edit.offsetTacticalPositions(snapshot, [5, -10]), { known: [-35, 70], origin: [5, -10] })
  })

  test(app + ': a mixed drag updates each anchor and its branches, in one persisted and reversible edit', () => {
    const { storage, edit, history, round, read } = withApp(app)
    const init = storage.createEmptyMapState()
    init.vehicles.attack = [{ uid: 'tank', name: '主战坦克', side: 'attack', team: 'B', lat: -10, lng: 20, rotation: 60, fireLineEnabled: true }]
    init.vehicles.defense = [{ ...init.vehicles.attack[0], lat: -55, lng: 77 }]
    init.operators.attack = [{ uid: 'soldier', name: '干员', side: 'defense', team: 'A', lat: -30, lng: 70 }]
    init.teams.attack = [{ uid: 'team', name: 'A队', side: 'attack', team: 'A', lat: -40, lng: 80 }]
    init.buildings.attack = [{ uid: 'gun', name: '固定机枪', kind: 'fixed-machine-gun', side: 'attack', lat: -50, lng: 90 }]
    init.routes.attack = [
      branch('deep', 'end-child', 0),
      branch('end-child', 'main', 7),
      branch('start-child', 'main', 0),
      route('main', { anchorMode: 'vehicle', anchorVehicleUid: 'tank', target: target('operator', 'soldier') }),
      route('soldier-route', { anchorMode: 'operator', anchorOperatorUid: 'soldier', target: target('building', 'gun') }),
      route('team-route', { anchorMode: 'team', teamMarkerUid: 'team', target: target('vehicle', 'tank') }),
      route('building-route', { anchorMode: 'building', anchorBuildingUid: 'gun', target: target('team', 'team') }),
      route('legacy-building', { waypoints: [[-50, 90], [-52, 95]] }),
    ]
    init.routes.defense = [route('other-view', { side: 'defense', anchorMode: 'vehicle', anchorVehicleUid: 'tank' })]
    init.drawings = { attack: terrainDrawing(20, -10), defense: terrainDrawing(99, -99) }
    const originalStage = storage.snapshotTacticalBucket(storage.createEmptyMapState(), 'S2', 1)
    const originalRound = storage.snapshotTacticalBucket(storage.createEmptyMapState(), 'S1', 2)
    init.tacticalBuckets = { activeKey: '', buckets: { [originalStage.key]: originalStage, [originalRound.key]: originalRound } }
    const seeded = storage.syncActiveTacticalBucket(init, 'S1')
    const state = storage.applyTacticalBucket(seeded, seeded.tacticalBuckets.buckets['S1:R1'])
    const before = structuredClone(state)
    const drawing = { before: init.drawings.attack, after: terrainDrawing(21, -15) }
    const positions = { vehicle: { tank: [-15, 21] }, operator: { soldier: [-35, 71] }, team: { team: [-45, 81] }, building: { gun: [-55, 91] } }
    const entry = edit.prepareTacticalEdit(state, 'attack', { kind: 'move', selection: { positions, drawing } }, read)
    assert.deepEqual(state, before, 'preparing the commit does not mutate the active or stored buckets')
    const saved = storage.syncActiveTacticalBucket(entry.next, 'S1')
    assert.equal(saved.tacticalBuckets.buckets['S1:R1'].drawings.attack, drawing.after)
    assert.deepEqual(JSON.parse(saved.drawings.attack).features[0].geometry.coordinates, [21, -15])
    assert.equal(saved.vehicles.attack[0].rotation, 60)
    assert.equal(saved.vehicles.attack[0].fireLineEnabled, true)
    assert.equal(saved.operators.attack[0].side, 'defense', 'the view bucket is not the piece faction')
    assert.deepEqual(saved.vehicles.defense, state.vehicles.defense)
    assert.deepEqual(saved.routes.defense, state.routes.defense)
    const routes = Object.fromEntries(saved.routes.attack.map(value => [value.uid, value]))
    assert.deepEqual(routes.main.waypoints, [[-15, 21], [-15, 25], [-35, 71]])
    assert.deepEqual(routes['start-child'].waypoints[0], positions.vehicle.tank)
    assert.equal(routes['end-child'].branchFromWaypointIndex, 2)
    assert.deepEqual(routes['end-child'].waypoints[0], positions.operator.soldier)
    assert.deepEqual(routes.deep.waypoints[0], positions.operator.soldier)
    assert.deepEqual(routes['soldier-route'].waypoints[0], positions.operator.soldier)
    assert.deepEqual(routes['soldier-route'].waypoints.at(-1), positions.building.gun)
    assert.deepEqual(routes['team-route'].waypoints[0], positions.team.team)
    assert.deepEqual(routes['team-route'].waypoints.at(-1), positions.vehicle.tank)
    assert.deepEqual(routes['building-route'].waypoints[0], positions.building.gun)
    assert.deepEqual(routes['building-route'].waypoints.at(-1), positions.team.team)
    assert.equal(routes['legacy-building'].anchorBuildingUid, 'gun')
    assert.deepEqual(routes['legacy-building'].waypoints[0], positions.building.gun)

    const bucket = { undo: [], redo: [] }
    assert.equal(history.recordTacticalHistory(bucket, entry), true)
    const newDefenseDrawing = terrainDrawing(101, -101)
    const changed = { ...saved, drawings: { ...saved.drawings, defense: newDefenseDrawing },
      fieldSupports: { attack: [{ uid: 'independent-support' }], defense: [] },
      wargame: { ...saved.wargame, notesMarkdown: '编辑期间的备注' } }
    const applyStep = (current, direction) => storage.syncActiveTacticalBucket(
      history.replayTacticalHistory(current, history.takeTacticalHistoryStep(bucket, direction), direction), 'S1',
    )
    const undone = applyStep(changed, 'undo')
    assert.equal(bucket.undo.length, 0, 'drawing and four pieces use a single history entry')
    assert.equal(undone.drawings.attack, drawing.before)
    assert.equal(undone.drawings.defense, newDefenseDrawing)
    assert.equal(undone.fieldSupports, changed.fieldSupports)
    assert.equal(undone.wargame, changed.wargame)
    assert.deepEqual(undone.routes.attack, storage.routesBucketOf(before).attack)
    for (const [kind, field] of [['vehicle', 'vehicles'], ['operator', 'operators'], ['team', 'teams'], ['building', 'buildings']]) {
      const id = Object.keys(positions[kind])[0]
      assert.equal(undone[field].attack[0].lat, before[field].attack[0].lat)
      assert.equal(saved[field].attack[0].lat, positions[kind][id][0])
    }
    const redone = applyStep(undone, 'redo')
    assert.equal(redone.drawings.attack, drawing.after)
    assert.deepEqual(redone.routes.attack, saved.routes.attack)
    assert.equal(redone.tacticalBuckets.buckets['S2:R1'], originalStage)
    assert.equal(redone.tacticalBuckets.buckets['S1:R2'], originalRound)
    const roundStorage = { roundOf: s => storage.wargameOf(s).round, key: storage.tacticalBucketKey,
      snapshot: storage.snapshotTacticalBucket, apply: storage.applyTacticalBucket, create: storage.createTacticalRound }
    const selectRound = (s, n) => round.applyTacticalRoundAction(s, 'S1', { kind: 'select', round: n }, roundStorage)
    assert.equal(selectRound(redone, 2).drawings.attack, originalRound.drawings.attack)
    assert.equal(selectRound(selectRound(redone, 2), 1).drawings.attack, drawing.after)
  })
}

const { storage, edit, history, position, read } = withApp('2d')
const blank = () => ({ undo: [], redo: [] })

test('drawing frames keep GeoJSON order and preserve undo when the renderer saved first', () => {
  const state = storage.createEmptyMapState()
  const before = state.drawings.attack
  const after = terrainDrawing(65, -25)
  const savedBeforeCommit = edit.replaceTacticalDrawing(state, 'attack', after)
  const entry = edit.prepareTacticalEdit(savedBeforeCommit, 'attack', { kind: 'drawing', drawing: { before, after } }, read)
  assert.equal(entry.next, savedBeforeCommit)
  assert.equal(entry.before.drawings.attack, before)
  assert.equal(entry.after.drawings.attack, after)
  assert.deepEqual(JSON.parse(entry.after.drawings.attack).features[0].geometry.coordinates, [65, -25])
  assert.equal(history.replayTacticalHistory(entry.next, entry, 'undo').drawings.attack, before)
  assert.equal(edit.prepareTacticalEdit(entry.next, 'attack', { kind: 'drawing', drawing: { before: after, after } }, read), null)
})

test('no-op, missing or non-finite moves and ambiguous legacy anchors do not attach to the wrong unit', () => {
  const state = storage.createEmptyMapState()
  state.buildings.attack = ['a', 'b'].map(uid => ({ uid, name: uid, kind: 'fixed-machine-gun', side: 'attack', lat: -10, lng: 20, rotation: 0 }))
  state.routes.attack = [route('free-route')]
  const move = positions => edit.prepareTacticalEdit(state, 'attack', { kind: 'move', selection: { positions } }, read)
  assert.equal(move({ building: { a: [-10, 20], b: [Infinity, 20], unknown: [40, 80] } }), null)
  const after = move({ building: { a: [-20, 30], b: [-40, 60] } }).next
  assert.equal(after.routes, state.routes)
  assert.equal(after.routes.attack[0].anchorMode, 'free')
})

test('undo and redo restore affected skill actions without rolling back new actions from the other view', () => {
  const state = storage.createEmptyMapState()
  const ours = { uid: 'our-skill', side: 'attack' }
  const theirs = { uid: 'their-skill', side: 'defense' }
  const newer = { uid: 'new-skill', side: 'defense' }
  state.skillActions = [ours, theirs]
  const before = edit.captureTacticalEditSnapshot(state, read)
  const entry = { before, after: { ...before, skillActions: [theirs] } }
  const current = { ...state, skillActions: [theirs, newer] }
  const undone = history.replayTacticalHistory(current, entry, 'undo')
  assert.deepEqual(undone.skillActions.map(action => action.uid).sort(), [newer.uid, ours.uid, theirs.uid].sort())
  assert.equal(undone.skillActions.find(action => action.uid === newer.uid), newer)
  const redone = history.replayTacticalHistory(undone, entry, 'redo')
  assert.deepEqual(redone.skillActions, current.skillActions)
})

test('branch synchronization is order independent, detaches orphans and does not traverse a cycle', () => {
  const root = route('root')
  const orphan = branch('orphan', 'missing', 0)
  const childOfOrphan = branch('child-of-orphan', 'orphan', 2)
  const loopA = branch('loopA', 'loopB', 0), loopB = branch('loopB', 'loopA', 0)
  const dangling = branch('dangling', 'loopA', 2)
  const deep = Array.from({ length: 1200 }, (_, i) => branch('r' + i, i ? 'r' + (i - 1) : root.uid, i ? 0 : 2))
  const routes = [...deep.reverse(), root, childOfOrphan, orphan, loopA, loopB, dangling]
  const synced = position.syncBranchRouteOrigins(routes)
  assert.equal(synced[0].uid, 'r1199')
  assert.deepEqual(synced[0].waypoints[0], root.waypoints.at(-1))
  assert.equal(synced.find(r => r.uid === 'orphan').anchorMode, 'free')
  assert.deepEqual(synced.find(r => r.uid === 'child-of-orphan').waypoints[0], orphan.waypoints.at(-1))
  assert.deepEqual(synced.slice(-3), [loopA, loopB, dangling])
  assert.equal(position.syncBranchRouteOrigins(synced), synced)
})

test('a rotation burst records the first state immediately and only merges matching consecutive events', () => {
  const state = storage.createEmptyMapState()
  state.vehicles.attack = [{ uid: 'vehicle', name: '主战坦克', side: 'attack', lat: -10, lng: 20, rotation: 0 }]
  const rotate = (s, rotation) => edit.prepareTacticalEdit(s, 'attack',
    { kind: 'rotate', piece: 'vehicle', uid: 'vehicle', rotation }, read)
  const rotation = 'vehicle:vehicle'
  const bucket = blank()
  const a = rotate(state, 15), b = rotate(a.next, 30), c = rotate(b.next, 45)
  assert.equal(history.recordTacticalHistory(bucket, a, rotation, 1000), true)
  assert.equal(bucket.undo.length, 1, 'undo immediately available: no timeout commits')
  history.recordTacticalHistory(bucket, b, rotation, 1300)
  assert.equal(bucket.undo.length, 1)
  assert.equal(bucket.undo[0].before.vehicles.attack[0].rotation, 0)
  assert.equal(bucket.undo[0].after.vehicles.attack[0].rotation, 30)
  history.recordTacticalHistory(bucket, c, rotation, 1601)
  assert.equal(bucket.undo.length, 2)
  const drawing = edit.prepareTacticalEdit(c.next, 'attack',
    { kind: 'drawing', drawing: { before: c.next.drawings.attack, after: terrainDrawing(61, -10) } }, read)
  history.recordTacticalHistory(bucket, drawing, undefined, 1650)
  history.recordTacticalHistory(bucket, rotate(drawing.next, 60), rotation, 1690)
  assert.equal(bucket.undo.length, 4)
  const undone = history.takeTacticalHistoryStep(bucket, 'undo')
  assert.equal(undone.before.vehicles.attack[0].rotation, 45)
  assert.equal(bucket.redo.length, 1)
  history.recordTacticalHistory(bucket, rotate(drawing.next, 20), rotation, 1700)
  assert.equal(bucket.redo.length, 0)
  assert.equal(bucket.undo.length, 4)
  assert.equal(rotate(drawing.next, 45), null)

  const returning = blank()
  history.recordTacticalHistory(returning, a, rotation, 1000)
  history.recordTacticalHistory(returning, rotate(a.next, 0), rotation, 1100)
  assert.equal(returning.undo.length, 0, 'a completed wheel burst with no net change is not an edit')
})

test('map, mode, data platform, stage, round and view histories are independent; deleting a round clears both views only', () => {
  const base = ['pc:attack-defense:trench', 'S1', 2, 'attack']
  const variants = [
    base, [...base.slice(0, 3), 'defense'],
    [base[0], 'S1', 1, 'attack'], [base[0], 'S2', 2, 'attack'],
    ['pc:winner-takes-all:trench', ...base.slice(1)],
    ['mobile:attack-defense:trench', ...base.slice(1)],
    ['pc:attack-defense:ember', ...base.slice(1)],
  ]
  const keys = variants.map(args => history.tacticalHistoryKey(...args))
  assert.equal(new Set(keys).size, variants.length)
  const state = storage.createEmptyMapState()
  const entry = edit.prepareTacticalEdit(state, 'attack', { kind: 'drawing', drawing: { before: state.drawings.attack, after: terrainDrawing(80, -26) } }, read)
  const buckets = new Map(keys.map((key) => {
    const bucket = blank()
    history.recordTacticalHistory(bucket, entry)
    return [key, bucket]
  }))
  history.takeTacticalHistoryStep(buckets.get(keys[1]), 'undo')
  assert.equal(buckets.get(keys[0]).undo.length, 1, 'other view can undo without changing our stack')
  history.discardTacticalRoundHistory(buckets, ...base.slice(0, 3))
  assert.deepEqual([...buckets.keys()], keys.slice(2))
  assert.equal(history.takeTacticalHistoryStep(buckets.get(keys[0]), 'undo'), undefined)
  assert.equal(history.takeTacticalHistoryStep(buckets.get(keys[1]), 'redo'), undefined)
})
