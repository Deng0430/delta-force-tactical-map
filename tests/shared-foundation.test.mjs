import test from 'node:test'
import assert from 'node:assert/strict'
import { mapToModel, modelToMap, contextIdentity } from '../packages/core/src/contracts.ts'

test('map/model conversions preserve map coordinates and real altitude without view exaggeration', () => {
  const c = { originLat: -128, originLng: 128, metersPerMapUnit: 4.6875 }
  for (const p of [{ lat: 0, lng: 0 }, { lat: -256, lng: 256 }, { lat: -117.25, lng: 155.3 }]) {
    const world = mapToModel(p, 17.35, c), restored = modelToMap(world, c)
    assert.ok(Math.abs(restored.lat - p.lat) < 1e-10)
    assert.ok(Math.abs(restored.lng - p.lng) < 1e-10)
    assert.equal(restored.altitudeMeters, 17.35)
  }
  assert.deepEqual(mapToModel({ lat: -128, lng: 128 }, 0, c), { x: 0, y: 0, z: -0 })
})
test('calibration is explicit and invalid values are rejected', () => {
  assert.throws(() => mapToModel({ lat: 0, lng: 0 }, 0, { originLat: 0, originLng: 0, metersPerMapUnit: 0 }))
  assert.throws(() => mapToModel({ lat: NaN, lng: 0 }, 0, { originLat: 0, originLng: 0, metersPerMapUnit: 1 }))
})
test('context identity separates platform, mode, map, stage and round, even with delimiters', () => {
  const base = { gameDataPlatform: 'pc', modeId: 'attack-defense', mapId: 'trench', stageId: 'S1', roundId: 'r1' }
  const keys = [contextIdentity(base)]
  for (const [field, value] of Object.entries({ gameDataPlatform: 'mobile', modeId: 'winner-takes-all', mapId: 'ember', stageId: 'S2', roundId: 'r2' })) keys.push(contextIdentity({ ...base, [field]: value }))
  assert.equal(new Set(keys).size, keys.length)
  assert.notEqual(contextIdentity({ ...base, mapId: 'a:b', stageId: 'c' }), contextIdentity({ ...base, mapId: 'a', stageId: 'b:c' }))
  assert.throws(() => contextIdentity({ ...base, roundId: '' }))
})
