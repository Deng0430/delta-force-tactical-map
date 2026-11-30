import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { applyTacticalRoundAction, listTacticalRounds } from '../packages/core/src/tactical-rounds.ts'
import { battleContextForStageChange, objectiveStateKey } from '../packages/core/src/objective-states.ts'

const root = path.resolve(import.meta.dirname, '..')

for (const app of ['2d', '3d']) {
  test(app + ': shared round actions work with real stored data and preserve stage isolation', () => {
    const appRoot = path.join(root, 'apps', app)
    const require = createRequire(path.join(appRoot, 'package.json'))
    // Storage shares an empty-GeoJSON helper with Leaflet geometry code.
    // No renderer methods are used by these real snapshot/restore operations.
    const load = require('./scripts/lib/load-config-module.cjs').createConfigLoader(appRoot, { leaflet: {} })
    const storage = load('src/utils/storage.ts')
    const { buildDefaultOperators } = load('src/config/operators.ts')
    const adapter = {
      roundOf: state => storage.wargameOf(state).round,
      key: storage.tacticalBucketKey,
      snapshot: storage.snapshotTacticalBucket,
      apply: storage.applyTacticalBucket,
      create: storage.createTacticalRound,
    }
    const apply = (state, action) => applyTacticalRoundAction(state, 'S1', action, adapter)
    const state = storage.createEmptyMapState()
    const reserve = buildDefaultOperators('attack')[0]
    state.operators.attack = [{ ...reserve, name: '测试小队长', lat: -120, lng: 100 }]
    const other = adapter.snapshot(storage.createEmptyMapState(), 'S2', 9)
    state.tacticalBuckets = { activeKey: '', buckets: { [other.key]: other } }
    const before = structuredClone(state)

    const copied = apply(state, { kind: 'copy' })
    assert.equal(copied.wargame.round, 2, 'another stage must not increase the copy number')
    assert.equal(copied.operators.attack[0].lat, -120)
    assert.notEqual(copied.tacticalBuckets.buckets['S1:R1'].operators.attack, copied.operators.attack)
    assert.deepEqual(state, before)

    const blank = apply(copied, { kind: 'new' })
    assert.equal(blank.wargame.round, 3)
    assert.equal(blank.operators.attack[0].name, '测试小队长')
    assert.equal(blank.operators.attack[0].lat, null)
    assert.equal(blank.operators.attack[0].lng, null)
    assert.deepEqual(listTacticalRounds(blank.tacticalBuckets, 1, 'S1'), [1, 2, 3])
    assert.deepEqual(listTacticalRounds(blank.tacticalBuckets, 1, 'S2'), [9])

    const selected = apply(blank, { kind: 'select', round: 1 })
    assert.equal(selected.operators.attack[0].lat, -120)
    const advanced = apply(selected, { kind: 'new' })
    assert.equal(advanced.wargame.round, 2, 'advancing to an existing plan must not overwrite it')
    assert.equal(advanced.operators.attack[0].lat, -120)
    const removedCopy = apply(advanced, { kind: 'delete' })
    assert.equal(removedCopy.wargame.round, 1)
    assert.deepEqual(listTacticalRounds(removedCopy.tacticalBuckets, 1, 'S1'), [1, 3])
    assert.deepEqual(removedCopy.tacticalBuckets.buckets[other.key], other)
    const removedBlank = apply(apply(removedCopy, { kind: 'select', round: 3 }), { kind: 'delete' })
    assert.equal(apply(removedBlank, { kind: 'delete' }), removedBlank, 'never delete the last round in a stage')
  })
}

test('shared stage transition keeps same-name objectives and countdowns in their own stages', () => {
  const stages = [
    { id: 'S3', points: [{ name: '据点C2' }] },
    { id: 'S4', points: [{ name: '据点C2' }] },
    { id: 'S5', points: [{ name: '据点D' }] },
  ]
  const [s3, s4, s5] = stages.map(stage => objectiveStateKey(stage.id, stage.points[0].name))
  const origin = {
    tickets: { attack: 200, defense: null }, matchTimeSeconds: 80, mapEvents: ['test-event'],
    objectiveStates: { [s4]: { owner: 'defense', capturingSide: 'attack', progress: 37 } },
    objectiveCountdowns: { '据点C2': 20, [s4]: 60 },
  }
  const advanced = battleContextForStageChange(origin, stages, 0, 1)
  assert.deepEqual(advanced.objectiveStates[s3], { owner: 'attack', capturingSide: null, progress: 100 })
  assert.deepEqual(advanced.objectiveStates[s4], { owner: 'neutral', capturingSide: null, progress: 0 })
  assert.deepEqual(advanced.objectiveStates[s5], { owner: 'defense', capturingSide: null, progress: 100 })
  assert.deepEqual(advanced.objectiveCountdowns, { [s3]: 20, [s4]: 60 })
  assert.equal(origin.objectiveStates[s4].progress, 37)
  assert.equal(advanced.tickets.attack, 200)
  assert.deepEqual(advanced.mapEvents, ['test-event'])
  const restored = battleContextForStageChange(advanced, stages, 1, 0)
  assert.equal(restored.objectiveStates[s3].owner, 'neutral')
  assert.equal(restored.objectiveStates[s4].owner, 'defense')
})
