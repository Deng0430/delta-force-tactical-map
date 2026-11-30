const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const regionFile = 'source/PC提取资源/堑壕战/模式数据/指挥官_MapID605/区域与据点.json'
const vehicleFile = 'source/PC提取资源/堑壕战/模式数据/指挥官_MapID605/载具规则.json'
const gameplayFile = 'source/PC提取资源/堑壕战/区域与据点/PC关卡提取.json'
const targetFile = 'src/config/trenchPcWinnerData.json'
const vehicleIcons = { 1102001: 'orvtjc', 1101004: 'lstjp', 1101006: 'sxzjc' }
const wheeledTankPointUid = 'builtin_pc_trench_S1_GTI_WheeledTank'
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

function latLng([x, y]) {
  assert.ok(Number.isFinite(x) && Number.isFinite(y))
  return [-(y + 163500) * 256 / 120000, (x - 42500) * 256 / 120000]
}

function buildSnapshot() {
  const regionBytes = fs.readFileSync(path.join(root, regionFile))
  const vehicleBytes = fs.readFileSync(path.join(root, vehicleFile))
  const gameplayBytes = fs.readFileSync(path.join(root, gameplayFile))
  const regions = JSON.parse(regionBytes)
  const vehicles = JSON.parse(vehicleBytes)
  const gameplay = JSON.parse(gameplayBytes)
  const official = JSON.parse(fs.readFileSync(path.join(root, 'src/config/winnerTakesAllOfficial.json'), 'utf8')).maps.trench
  assert.equal(regions.map_id, 605)
  assert.equal(regions.mode, 'winner-takes-all')
  assert.equal(regions.mode_MapConfig_level_reference_verified, true)
  assert.equal(vehicles.map_id, 605)
  assert.equal(vehicles.table_and_level_binding_verified, true)
  assert.equal(regions.regions.length, 22)

  const stages = regions.stages.map((stage) => {
    const areas = regions.regions.filter((region) => region.stage === stage.id)
    const area = (kind) => {
      const matches = areas.filter((region) => region.kind === kind)
      assert.equal(matches.length, 1)
      return matches[0].world_xyz_ue_cm.map(latLng)
    }
    const points = regions.regions.filter((region) => region.stage === stage.id && region.kind === 'objective_capture')
    const objectives = points.map((region) => {
      const objective = gameplay.objectives.find((point) => point.stage === stage.id && point.icon === region.label)
      assert.ok(objective)
      const name = region.label === 'C' ? '据点C1' : `据点${region.label}`
      assert.ok(official.stages.find((item) => item.id === stage.id).points.some((point) => point.name === name))
      const [lat, lng] = latLng(objective.world_xyz_ue_cm)
      return { name, sourceLabel: region.label, lat, lng, captureArea: region.world_xyz_ue_cm.map(latLng) }
    })
    return { id: stage.id, sourceSectorId: stage.sector_id,
      frontline: area('sector_activity'), attackBaseZone: area('attack_activity'),
      defenseBaseZone: area('defense_activity'), objectives }
  })
  assert.deepEqual(stages.map((stage) => stage.id), ['S1', 'S2', 'S3', 'S4', 'S5'])
  assert.equal(stages.flatMap((stage) => stage.objectives).length, 7)

  const refreshPoints = new Map()
  const refreshRulePoints = []
  for (const source of vehicles.unique_rules.filter((rule) => rule.source_branch === 'CampSpawnerDataSectorData')) {
    assert.equal(source.condition_map.length, 1)
    const condition = source.condition_map[0]
    const entries = condition.value.BattleFieldSpawnerActiveConditionInfoMap
    assert.equal(entries.length, 1)
    assert.equal(entries[0].key, 'EVehicleSpawnerActiveConditionType::ELeftVoteLessthanX')
    const objective = String.fromCharCode('A'.charCodeAt(0) + condition.key)
    const icon = vehicleIcons[source.vehicle_id]
    assert.ok(icon)
    const matches = official.vehicleRefreshRules.filter((rule) => rule.objective === objective
      && rule.vehicle.icon === icon && rule.trigger.type === 'tickets' && rule.trigger.value === entries[0].value)
    assert.equal(matches.length, 1)
    assert.equal(source.locations.length, 1)
    const rule = matches[0]
    const uid = source.vehicle_id === 1101004 ? wheeledTankPointUid : rule.refreshPointUid
    const [lat, lng] = latLng(source.locations[0].world_xyz_ue_cm)
    const original = official.vehicleRefreshPoints.find((point) => point.uid === uid)
    refreshPoints.set(uid, {
      uid, name: original?.name ?? 'S1/S2 · FSV 轮式突击炮刷新位置',
      lat, lng, spawnerId: source.spawner_id,
    })
    refreshRulePoints.push({ uid: rule.uid, objective, icon, triggerValue: entries[0].value,
      refreshPointUid: uid, spawnerId: source.spawner_id })
  }
  assert.equal(refreshPoints.size, 6)
  assert.equal(refreshRulePoints.length, 7)
  return {
    format: 'deltaforce-trench-pc-winner-data', schemaVersion: 1, updatedAt: '2026-11-11',
    source: {
      platform: 'pc', mapId: 605, mode: 'winner-takes-all', modeBindingVerified: true,
      asset: regions.source_level, regionFile, regionFileSha256: sha256(regionBytes),
      vehicleFile, vehicleFileSha256: sha256(vehicleBytes),
      gameplayFile, gameplayFileSha256: sha256(gameplayBytes),
      geometryScope: regions.geometry_scope,
      runtimeModeRegionChangesVerified: regions.runtime_mode_specific_region_changes_verified,
      coordinateTransform: { worldCenterXYcm: [102500, -103500], worldExtentXYcm: [60000, 60000],
        lat: '-(Y+163500)*256/120000', lng: '(X-42500)*256/120000' },
    },
    stages, refreshPoints: [...refreshPoints.values()], refreshRulePoints,
  }
}

if (require.main === module) {
  const result = `${JSON.stringify(buildSnapshot(), null, 2)}\n`
  const target = path.join(root, targetFile)
  if (process.argv.includes('--check')) {
    assert.equal(fs.readFileSync(target, 'utf8'), result)
    console.log('Trench PC winner snapshot matches MapID 605 source data.')
  } else {
    fs.writeFileSync(target, result)
    console.log(`Updated ${targetFile}`)
  }
}

module.exports = { buildSnapshot }
