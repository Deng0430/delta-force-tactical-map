const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const root = path.resolve(__dirname, '..')
const sourceFile = 'source/手游提取资源/烬区/区域与据点/阶段活动区_补充提取/完整活动区对比/完整分阶段区域_含活动区与占领区.json'
const targetFile = 'src/config/emberClientRegions.json'
const pcTargetFile = 'src/config/emberPcWinnerS1.json'
const pcSourceFile = '../map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander.json'
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

function buildSnapshot() {
  const bytes = fs.readFileSync(path.join(root, sourceFile))
  const source = JSON.parse(bytes.toString('utf8'))
  assert.equal(source.pc_winner_client_mapping_verified, false)
  assert.equal(source.stages.length, 3)
  const copyPoints = (points) => points.map((p) => {
    assert.equal(p.length, 2)
    assert.ok(p.every(Number.isFinite))
    return [...p]
  })
  const stages = source.stages.map((stage) => {
    const region = (role) => {
      const matches = stage.activity_regions.filter((r) => r.region_kind === role)
      assert.equal(matches.length, 1)
      return matches[0]
    }
    const main = region('sector_activity')
    assert.equal(main.coordinate_source, 'serialized WorldSplinePoint')
    assert.equal(main.cached_world_validation.pointwise_max_error_cm, 0)
    return {
      id: stage.source_stage,
      sourceSectorId: stage.source_sector_id,
      frontline: copyPoints(main.tool_latlng_calibrated),
      attackBaseZone: copyPoints(region('attack_activity').tool_latlng_calibrated),
      defenseBaseZone: copyPoints(region('defense_activity').tool_latlng_calibrated),
      captureAreas: Object.fromEntries(stage.objectives.map((o) => [
        `据点${o.objective_label}`, copyPoints(o.capture_region.tool_latlng_calibrated),
      ])),
      geometryDiagnostics: stage.activity_regions.map((r) => ({
        role: r.region_kind,
        sourceComponent: r.source_component,
        validInXY: r.geometry_status_xy.valid_polygon,
        validity: r.geometry_status_xy.reason,
      })),
    }
  })
  assert.deepEqual(stages.map((s) => s.id), ['S1', 'S2', 'S3'])
  assert.deepEqual(stages.map((s) => s.frontline.length), [40, 38, 9])
  assert.deepEqual(stages.map((s) => s.attackBaseZone.length), [21, 36, 32])
  assert.deepEqual(stages.map((s) => s.defenseBaseZone.length), [34, 9, 4])
  assert.equal(stages.flatMap((s) => Object.values(s.captureAreas)).reduce((n, pts) => n + pts.length, 0), 131)
  return {
    format: 'deltaforce-ember-client-regions',
    schemaVersion: 1,
    updatedAt: '2026-11-09',
    source: {
      kind: 'shared-breakthrough-world',
      asset: source.source_asset,
      pak: source.source_pak,
      sourceFile,
      sourceFileSha256: sha256(bytes),
      parsedAssetSha256: source.source_parsed_sha256,
      headerSha256: source.header_sha256,
      exportsSha256: source.exports_sha256,
      pcWinnerMappingVerified: false,
      independentS4Recovered: false,
      appliedContexts: ['pc:attack-defense', 'mobile:attack-defense', 'pc:winner-takes-all', 'mobile:winner-takes-all'],
      applicationNote: '用户指定将共用关卡的 S1–S3 区域用于双端攻防和胜者；S4 按用户确认保留攻方两个复活点，仅有 C2 据点及占领区，其他从对应 S3 独立复制。此项是人工确认的应用覆盖，未声称提取到独立 S4。',
    },
    stages,
  }
}

function buildPcWinnerSnapshot() {
  const bytes = fs.readFileSync(path.resolve(root, pcSourceFile))
  const source = JSON.parse(bytes)
  assert.equal(source.summary.mode_binding_verified, true)
  assert.equal(source.summary.map_id, 602)
  assert.equal(source.summary.submode, 'EDFMGamePlaySubMode::GamePlaySubMode_Commander')
  const region = source.regions.find((r) => r.stage === '10020' && r.kind === 'sector_activity')
  assert.equal(region.point_count, 35)
  const previous = JSON.parse(fs.readFileSync(path.join(root, sourceFile), 'utf8'))
  const matrix = previous.calibration.world_xy_cm_to_tool_latlng_affine
  const frontline = region.world_xyz_ue_cm.map(([x, y]) => [
    x * matrix[0][0] + y * matrix[1][0] + matrix[2][0],
    x * matrix[0][1] + y * matrix[1][1] + matrix[2][1],
  ])
  return {
    format: 'deltaforce-ember-pc-winner-s1',
    schemaVersion: 1,
    source: {
      platform: 'pc', mapId: 602, matchModeId: source.summary.match_mode_id,
      resourceVersion: source.summary.resource_version,
      modeBindingVerified: true,
      sourceDataFile: pcSourceFile, sourceDataSha256: sha256(bytes),
      asset: source.binding.map_config.LevelFullPath,
      component: region.component_path,
      pak: source.binding.named_level.pak,
      headerSha256: source.level_header_sha256,
      payloadSha256: source.level_payload_sha256,
      calibration: { worldXYcmToToolLatLng: matrix, basis: 'existing-five-objective-registration' },
    },
    stageId: 'S1', sourceSectorId: '10020',
    worldXYZcm: region.world_xyz_ue_cm,
    frontline,
  }
}

if (require.main === module) {
  const pcWinner = process.argv.includes('--pc-winner')
  const result = `${JSON.stringify(pcWinner ? buildPcWinnerSnapshot() : buildSnapshot(), null, 2)}\n`
  const target = path.join(root, pcWinner ? pcTargetFile : targetFile)
  if (process.argv.includes('--check')) {
    assert.equal(fs.readFileSync(target, 'utf8'), result, '烬区应用区域快照与提取源不一致，请运行同步脚本。')
    console.log(pcWinner ? 'PC winner S1 matches the verified PC source (35 vertices).' : 'Ember client regions match the extracted source (3 stages, 354 vertices).')
  } else {
    fs.writeFileSync(target, result)
    console.log(`Updated ${pcWinner ? pcTargetFile : targetFile}`)
  }
}

module.exports = { buildSnapshot, buildPcWinnerSnapshot }
