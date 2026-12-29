const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const load = createConfigLoader()
const { buildMapPropZiplineDisplay, normalizeZiplineEndpoint, withSpatialZiplineAnchors } = load('src/utils/mapZiplines.ts')
const snapshot = load('src/config/skyportPcHotfixData.json')
const ascent = load('src/config/ascentPcZiplines.json')
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const { loadModeConfigStore, normalizeModeConfigStore, buildOfficialModeData, buildRuntimeModeData, importModeConfigData } = load('src/utils/modeConfigStorage.ts')
const clone = (value) => JSON.parse(JSON.stringify(value))
const profile = (store, mode) => store.profiles.find((p) => p.id === mode)

test('Vertical ropes collapse to one badged position; only paired span endpoints make connections', () => {
  const props = snapshot.attackDefense.props.filter((p) => p.name === '滑索')
  const result = buildMapPropZiplineDisplay(props)
  assert.equal(result.markers.length, 19)
  assert.equal(result.endpoints.length, 4)
  assert.equal(result.midpoints.length, 2)
  assert.equal(result.markers.filter((p) => p.zipline.orientation === 'vertical').length, 19)
  assert.equal(result.connections.length, 2)
  for (const line of result.connections) {
    assert.equal(line.latlngs.length, 2)
    const endpoints = props.filter((p) => p.zipline.orientation === 'span'
      && JSON.stringify([p.stage, p.zipline.lineId]) === line.id)
    assert.deepEqual(line.latlngs, endpoints.map((p) => [p.lat, p.lng]))
  }
  assert.equal(buildMapPropZiplineDisplay(props, false).markers.length, 36)
  const span = props.find((p) => p.zipline.orientation === 'span')
  const missing = props.filter((p) => p !== span)
  assert.equal(buildMapPropZiplineDisplay(missing).connections.length, 1)
  const changed = clone(props)
  const moved = changed.find((p) => p.zipline.lineId === span.zipline.lineId && p.zipline.endpoint === 'red')
  moved.lat = -99
  assert.ok(buildMapPropZiplineDisplay(changed).connections.some((line) => line.latlngs.some(([lat]) => lat === -99)))
})

test('Legacy unpaired markers stay unchanged; malformed metadata and cross-stage pairs are not connected', () => {
  assert.equal(normalizeZiplineEndpoint({ lineId: 'bad', orientation: 'vertical', endpoint: 'red', elevationMeters: Infinity }), undefined)
  const prop = { name: '滑索', icon: 'q_hs', lat: -100, lng: 50, stage: '' }
  assert.deepEqual(buildMapPropZiplineDisplay([prop]), { markers: [prop], connections: [], endpoints: [], midpoints: [] })
  const span = snapshot.sharedZiplineProps.find((p) => p.zipline.orientation === 'span')
  const pair = clone(snapshot.sharedZiplineProps.filter((p) => p.zipline.lineId === span.zipline.lineId))
  pair[1].stage = 'S4'
  assert.equal(buildMapPropZiplineDisplay(pair).connections.length, 0)
})

test('3D pairs vertical and inclined anchors in metres, preserving 2D, stages and missing endpoints', () => {
  const point = (endpoint, elevationMeters, orientation = 'vertical', lng = 35) => ({
    name:'滑索', icon:'q_hs', lat:-112, lng, stage:'S1', zipline:{lineId:'pair', endpoint, orientation, elevationMeters},
  })
  const pair = [point('green', 12), point('red', -48)]
  const before = clone(pair)
  const spatial = buildMapPropZiplineDisplay(pair, '3d')
  assert.deepEqual(spatial.connections[0].latlngs, [[-112,35,12],[-112,35,-48]])
  assert.deepEqual(spatial.endpoints, pair)
  assert.equal(spatial.markers.length, 0)
  assert.equal(spatial.midpoints[0].prop.zipline.elevationMeters, -18)
  assert.deepEqual(pair,before)
  assert.deepEqual(buildMapPropZiplineDisplay(pair,'2d').markers, [pair[1]])
  assert.equal(buildMapPropZiplineDisplay([pair[0],{...pair[1],stage:'S2'}],'3d').connections.length,0)
  const span = [point('green',0,'span'),point('red',-42,'span',47)]
  assert.deepEqual(buildMapPropZiplineDisplay(span).connections[0].latlngs, [[-112,35],[-112,47]])
  assert.equal(buildMapPropZiplineDisplay(span,'3d').midpoints[0].prop.zipline.elevationMeters, -21)
  delete span[1].zipline.elevationMeters
  const custom = buildMapPropZiplineDisplay(span,'3d')
  assert.deepEqual(custom.midpoints[0].anchors, [[-112,35,0],[-112,47]])
  assert.equal(custom.midpoints[0].prop.zipline.elevationMeters, undefined)
})

test('Skyport S4 expands the two coincident XY pairs in 3D only, leaving custom and edited data alone', () => {
  const source = snapshot.attackDefense.props.filter((p) => p.zipline)
  const before = clone(source)
  const expand = (props) => withSpatialZiplineAnchors(props, 'skyport', 'pc', 'winner-takes-all')
  const spatial = expand(source)
  assert.equal(spatial.length, 42)
  assert.equal(buildMapPropZiplineDisplay(spatial, '3d').connections.length, 21)
  assert.deepEqual(spatial.slice(-2).map((p) => [p.stage, p.lat, p.lng, p.zipline.endpoint, p.zipline.elevationMeters]), [
    ['S4', -84.70834, 100.53282, 'red', 12.4731396484375],
    ['S4', -85.55725, 101.54171, 'red', 12.4731396484375],
  ])
  assert.deepEqual(source, before)
  assert.equal(expand(spatial), spatial)
  assert.equal(withSpatialZiplineAnchors(source, 'skyport', 'mobile', 'winner-takes-all'), source)
  assert.equal(withSpatialZiplineAnchors(source, 'skyport', 'pc', 'custom'), source)
  assert.equal(withSpatialZiplineAnchors(source, 'ember', 'pc', 'attack-defense'), source)
  const edited = clone(source.filter((p) => p.zipline.lineId !== spatial.at(-1).zipline.lineId))
  edited.find((p) => p.zipline.lineId === spatial.at(-2).zipline.lineId).lat -= 1
  assert.equal(expand(edited), edited)
})

test('all active 3D maps carry their original zipline heights on both platforms and both modes', () => {
  const store = loadModeConfigStore()
  for(const id of ['trench','ascent','flashpoint','stormeye','skyport','ember','brokentrack','fault','colosseum']) {
    let count = 0
    for(const platform of ['pc','mobile']) for(const mode of ['attack-defense','winner-takes-all']) {
      const source = buildRuntimeModeData(profile(store,mode),platform,id).map.props.filter(p=>p.zipline)
      const props = withSpatialZiplineAnchors(source,id,platform,mode)
      const spatial = buildMapPropZiplineDisplay(props,'3d')
      assert.equal(spatial.markers.length, 0, [id,platform,mode].join('/'))
      assert.equal(spatial.endpoints.length, props.length)
      for(const {id:lineId,latlngs} of spatial.connections) {
        const ends = props.filter(p=>JSON.stringify([p.stage,p.zipline.lineId])===lineId)
        assert.equal(ends.length, 2)
        for(const [index,color] of ['green','red'].entries()) {
          const p = ends.find(p=>p.zipline.endpoint===color)
          assert.ok(Number.isFinite(latlngs[index][2]))
          assert.deepEqual(latlngs[index], [p.lat,p.lng,p.zipline.elevationMeters])
        }
      }
      count += spatial.connections.length
    }
    assert.ok(count > 0, id)
  }
})

test('Span midpoint is derived without mutating endpoint data; standalone HTML helper matches runtime', () => {
  const a = { uid: 'a', name: '滑索', icon: 'q_hs', lat: -40, lng: 10, stageId: 'S1', zipline: { lineId: 'pair', orientation: 'span', endpoint: 'green', elevationMeters: 10 } }
  const b = { ...clone(a), uid: 'b', lat: -20, lng: 50, zipline: { ...a.zipline, endpoint: 'red', elevationMeters: 30 } }
  const input = [a, b]
  const before = clone(input)
  const result = buildMapPropZiplineDisplay(input)
  assert.equal(result.markers.length, 0)
  assert.deepEqual(result.endpoints, input)
  assert.equal(result.endpoints[0], a)
  assert.deepEqual([result.midpoints[0].prop.lat, result.midpoints[0].prop.lng], [-30, 30])
  assert.deepEqual(input, before)
  const embedded = new Function(`return (${buildMapPropZiplineDisplay.toString()})`)()
  assert.deepEqual(embedded(input), result)
  b.lat = -10
  assert.equal(buildMapPropZiplineDisplay(input).midpoints[0].prop.lat, -25)
  b.lat = a.lat; b.lng = a.lng
  assert.equal(buildMapPropZiplineDisplay(input).markers.length, 2)
  assert.equal(buildMapPropZiplineDisplay(input).midpoints.length, 0)
  assert.equal(buildMapPropZiplineDisplay([a]).markers[0], a)
  assert.equal(buildMapPropZiplineDisplay([a]).endpoints.length, 0)
})

test('v53 zipline migration retains edited positions, missing nodes, mobile, other maps and custom profiles', () => {
  const old = clone(loadModeConfigStore())
  old.version = 53
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const map = profile(old, mode).platformMaps.pc.skyport
    map.props.forEach((p) => { delete p.zipline })
    map.props.find((p) => p.name === '滑索').lat = -222
    const remove = map.props.find((p) => p.name === '滑索' && p.stageId === 'S4')
    map.props = map.props.filter((p) => p.uid !== remove.uid)
    map.props.push({ ...clone(map.props[0]), uid: 'user_prop', name: '自定义标注' })
  }
  old.profiles.push({ ...clone(profile(old, 'attack-defense')), id: 'custom-mode' })
  const saved = clone(old)
  const before = normalizeModeConfigStore({ ...clone(old), version: loadModeConfigStore().version })
  const migrated = normalizeModeConfigStore(old)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const map = profile(migrated, mode).platformMaps.pc.skyport
    const prior = profile(before, mode).platformMaps.pc.skyport
    // 后续迁移也会补元数据；两侧都只比较原有位置/身份，仍要求本次不移动或恢复节点。
    assert.deepEqual(clone(map.props.map(({ zipline, ...p }) => p)), clone(prior.props.map(({ zipline, ...p }) => p)))
    assert.ok(map.props.find((p) => p.name === '滑索').zipline)
    assert.equal(map.props.find((p) => p.uid === 'user_prop').zipline, undefined)
    assert.deepEqual(clone(profile(migrated, mode).platformMaps.mobile), clone(profile(before, mode).platformMaps.mobile))
    assert.deepEqual(clone(profile(migrated, mode).platformMaps.pc.ascent), clone(profile(before, mode).platformMaps.pc.ascent))
  }
  assert.deepEqual(clone(profile(migrated, 'custom-mode')), clone(profile(before, 'custom-mode')))
  assert.deepEqual(clone(normalizeModeConfigStore(migrated)), clone(migrated))
  assert.deepEqual(clone(old), saved)
})

test('Ascent renders four spans and five vertical ropes per mode from independent PC and mobile sources', () => {
  const store = loadModeConfigStore()
  const phone = load('src/config/phoneUpdateData.json')
  assert.equal(ascent.props.length, 18)
  assert.match(ascent.source.verticalFlag, /bIsVerticalZipline=true/)
  assert.ok(Object.values(ascent.legacyByMode).flat().every((p) => p.markerDifferenceMeters < 2))
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const runtime = buildRuntimeModeData(profile(store, mode), 'pc', 'ascent')
    const ropes = runtime.map.props.filter((p) => p.name === '滑索')
    assert.equal(ropes.length, 18)
    const display = buildMapPropZiplineDisplay(ropes)
    assert.equal(display.markers.length, 5)
    assert.equal(display.endpoints.length, 8)
    assert.equal(display.midpoints.length, 4)
    assert.equal(display.connections.length, 4)
    assert.equal(display.markers.filter((p) => p.zipline.orientation === 'vertical').length, 5)
    const mobile = buildRuntimeModeData(profile(store, mode), 'mobile', 'ascent').map.props.filter((p) => p.name === '滑索')
    const endpoints = (props) => props.map(({ lat, lng, zipline }) => ({ lat, lng, zipline }))
      .sort((a, b) => a.lat - b.lat || a.lng - b.lng)
    assert.equal(mobile.length, 18)
    assert.deepEqual(endpoints(mobile), endpoints(phone[mode].ascent.props.filter((p) => p.zipline)))
    const pcIds = new Set(ropes.map((p) => p.zipline.lineId))
    assert.ok(mobile.every((p) => !pcIds.has(p.zipline.lineId)))
    const mobileDisplay = buildMapPropZiplineDisplay(mobile)
    assert.equal(mobileDisplay.connections.length, 4)
    assert.equal(mobileDisplay.markers.filter((p) => p.zipline.orientation === 'vertical').length, 5)
  }
})

test('v55 Ascent migration retains original lower identities, deleted/moved nodes and user markers', () => {
  const old = clone(loadModeConfigStore())
  old.version = 55
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const map = profile(old, mode).platformMaps.pc.ascent
    map.props = [...map.props.filter((p) => p.name !== '滑索'), ...ascent.legacyByMode[mode].map((p) => ({
      uid: p.uid, lat: p.lat, lng: p.lng, name: '滑索', icon: 'q_hs', stageId: '*', verification: 'confirmed',
    }))]
    map.props.find((p) => p.uid === ascent.legacyByMode[mode][0].uid).lat = -210
    map.props = map.props.filter((p) => p.uid !== ascent.legacyByMode[mode][1].uid)
    map.props.push({ uid: 'custom_zipline', stageId: '*', name: '滑索', icon: 'q_hs', lat: -100, lng: 100, verification: 'draft' })
  }
  const before = clone(old)
  const migrated = normalizeModeConfigStore(old)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const map = profile(migrated, mode).platformMaps.pc.ascent
    assert.equal(map.props.find((p) => p.uid === ascent.legacyByMode[mode][0].uid).lat, -210)
    assert.ok(!map.props.some((p) => p.uid === ascent.legacyByMode[mode][1].uid))
    assert.equal(map.props.find((p) => p.uid === 'custom_zipline').zipline, undefined)
    assert.equal(buildMapPropZiplineDisplay(map.props).connections.length, 3)
    assert.deepEqual(clone(map.props.filter((p) => p.name !== '滑索')), profile(before, mode).platformMaps.pc.ascent.props.filter((p) => p.name !== '滑索'))
    assert.deepEqual(clone(profile(migrated, mode).platformMaps.mobile.ascent), profile(before, mode).platformMaps.mobile.ascent)
  }
  assert.deepEqual(clone(normalizeModeConfigStore(migrated)), clone(migrated))
  assert.deepEqual(clone(old), before)
})

test('v55 corrects only untouched Skyport inherited endpoint transforms', () => {
  const old = clone(loadModeConfigStore())
  old.version = 55
  const target = snapshot.sharedZiplineProps.find((p) => p.zipline.orientation === 'span' && p.zipline.endpoint === 'red')
  const companion = snapshot.sharedZiplineProps.find((p) => p.zipline.lineId === target.zipline.lineId && p.zipline.endpoint === 'green')
  const prior = snapshot.priorZiplinePositions.find((p) => p.uid === target.uid)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const props = profile(old, mode).platformMaps.pc.skyport.props
    Object.assign(props.find((p) => p.uid === target.uid), { lat: prior.latlng[0], lng: prior.latlng[1] })
    props.find((p) => p.uid === companion.uid).lat = -201
  }
  const migrated = normalizeModeConfigStore(old)
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const props = profile(migrated, mode).platformMaps.pc.skyport.props
    assert.deepEqual([props.find((p) => p.uid === target.uid).lat, props.find((p) => p.uid === target.uid).lng], [target.lat, target.lng])
    assert.equal(props.find((p) => p.uid === companion.uid).lat, -201)
  }
})

test('Pairing and orientation survive runtime, backup normalization and official export/import', () => {
  const store = loadModeConfigStore()
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const p = profile(store, mode)
    const exported = buildOfficialModeData(p, 'pc', 'skyport')
    assert.equal(buildMapPropZiplineDisplay(exported.maps.skyport.props.filter((p) => p.name === '滑索')).connections.length, 2)
    const imported = importModeConfigData(store, clone(exported), 'pc')
    const runtime = buildRuntimeModeData(profile(imported.store, mode), 'pc', 'skyport')
    assert.deepEqual(runtime.issues, [])
    assert.deepEqual(runtime.map.props, exported.maps.skyport.props)
  }
})
