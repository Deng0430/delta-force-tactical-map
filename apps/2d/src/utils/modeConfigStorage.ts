import type {
  GameModeProfile,
  ModeConfigStore,
  ModeConfigVerification,
  ModeDeployVehicle,
  ModeMapProp,
  ModeMapOverride,
  ModeObjectivePoint,
  ModeSpawnPoint,
  ModeStageDefinition,
  ModeVehicleRefreshPoint,
  ModeVehicleRefreshRule,
  ModeVehicleRefreshTriggerType,
  ModeZone,
  ModeZoneKind,
  ModeZoneRole,
  MapProp,
  Side,
  StageConfig,
  VehicleCategory,
} from '../types'
import { MAPS } from '../config/maps'
import { STAGES_BY_MAP } from '../config/points'
import { MAP_PROPS } from '../config/pointsStages'
import { DEPLOY_BY_MAP, DEPLOY_VEHICLE_CATALOG, localDeployIconUrl, type DeployVehicleEntry, type StageDeploy } from '../config/deployVehicles'
import winnerTakesAllOfficial from '../config/winnerTakesAllOfficial.json'
import mobileWinnerTakesAllOfficial from '../config/mobileWinnerTakesAllOfficial.json'
import { deployForPlatform, propsForPlatform, stagesForPlatform, type GameDataPlatform } from '../config/gameDataPlatform'
import { makeWinnerSpawnUid } from '../config/attackDefenseSpawns'
import { EMBER_CLIENT_REGION_NOTE, syncEmberClientRegionZones, withEmberClientRegions, withEmberPcWinnerS1Region } from '../config/emberClientRegions'
import { withEmberStageFourMap } from '../config/emberStageFour'
import { withFlashpointStageFour } from '../config/flashpointStageFour'
import { normalizeVehicleSpawnerInfo, syncEmberPcWinnerSpawnerInfo } from './vehicleSpawnerInfo'
import { withTrenchPcWinnerData } from '../config/trenchPcWinnerData'
import { trenchPcCommanderDefaults, trenchPcCommanderStageVehicles, withTrenchPcCommanderData } from '../config/trenchPcCommanderData'
import { normalizeDeploymentCount } from './deployVehicleCounts'
import { normalizeVehicleDeployPositions, syncEmberPcVehicleDeployPositions, syncAscentPcVehicleDeployPositions } from './vehicleDeployPositions'
import { normalizeZiplineEndpoint } from './mapZiplines'
import { withAscentPcZiplines } from '../config/ascentPcZiplines'
import { withAscentPcData, withAscentPcWeaponCorrections } from '../config/ascentPcData'
import { withAscentPcRefreshCoordinates } from '../config/ascentPcRefresh'
import { updateAscentPcDeploymentNote, withAscentPcWinnerDeployment } from '../config/ascentPcWinnerDeployment'
import { ascentPcAttackDefenseDefaults, ascentPcAttackDefenseStageVehicles, withAscentPcAttackDefense } from '../config/ascentPcAttackDefense'
import { repairFlashpointPcWinnerCooldowns, withFlashpointPcDeploymentReview, withFlashpointPcWinnerData, withFlashpointPcWinnerDeploymentLimits } from '../config/flashpointPcWinnerData'
import { withStormeyePcDeploymentReview, withStormeyePcWinnerData } from '../config/stormeyePcWinnerData'
import { PC_ORDINARY_ATTACK_DEFENSE_MAP_IDS, pcOrdinaryAttackDefenseDefaults, pcOrdinaryStageVehicles, restorePcOrdinaryEmberWebAmmo, withPcOrdinaryAttackDefense } from '../config/pcOrdinaryAttackDefense'
import { emberPcCommanderDefaults, emberPcCommanderStageVehicles, withEmberPcCommanderData, withEmberPcCommanderRetainedProps } from '../config/emberPcCommanderData'
import { normalizeAirSupplyInfo } from './airSupply'
import { withPcAirSupplyStations } from '../config/airSupplyStations'
import skyportPcHotfix from '../config/skyportPcHotfixData.json'
import { skyportPcAttackDefenseDefaults, withSkyportPcAttackDefense } from '../config/skyportPcAttackDefense'
import { reviewSkyportPcWinnerEvent, withSkyportPcWinnerVehicles } from '../config/skyportPcWinnerDeployment'
import { SKYPORT_PC_COMMANDER_NOTE, withSkyportPcHotfix, withSkyportPcCommanderRules, withSkyportPcStageFour, withSkyportPcS2FsvCondition, withoutSkyportPcS2FsvNote, withSkyportPcZiplineMetadata } from '../config/skyportPcHotfix'
import { brokentrackGunMarker, brokentrackModeDefaults, mergeBrokentrackGameplay } from '../config/brokentrackGameplay'
import { migrateMobileClient, mobileClientIds, withMobileClient } from '../config/mobileClient'
import { phoneMapIds, restoreEmberPhoneAmmo, withPhoneUpdate } from '../config/phoneUpdate'
import { refreshTriggerLabel } from './vehicleRefreshRules'
import { isVehicleRefreshRuleInStage } from './vehicleRefreshRuntime'
import { isUneditedV47Map } from './legacyModeDefaults47'

/** 正式应用模式配置的本地存储键。 */
export const MODE_CONFIG_STORAGE_KEY = 'deltaforce-mode-configs-v1'
export const MODE_CONFIG_SYNC_CHANNEL = 'deltaforce-mode-config-sync-v1'
export const MODE_CONFIG_SYNC_MESSAGE = 'deltaforce-mode-config-sync'
const MODE_STORAGE_VERSION = 84 as const

const SIDES: Side[] = ['attack', 'defense']
const VERIFICATIONS: ModeConfigVerification[] = ['draft', 'confirmed']
const ZONE_KINDS: ModeZoneKind[] = ['own', 'enemy', 'neutral', 'restricted']
const ZONE_ROLES: ModeZoneRole[] = ['attack-base', 'defense-base', 'capture', 'frontline', 'custom']
const VEHICLE_CATEGORIES: VehicleCategory[] = ['tank', 'ifv', 'apc', 'recon', 'helo', 'water', 'supply']
const VEHICLE_REFRESH_TRIGGER_TYPES: ModeVehicleRefreshTriggerType[] = ['tickets', 'match-time', 'objective-countdown', 'objective-captured', 'map-event']

export function emptyModeMapOverride(mapId: string): ModeMapOverride {
  return {
    mapId,
    notes: '',
    stages: (STAGES_BY_MAP[mapId] ?? []).map((stage) => ({ id: stage.id, label: stage.label })),
    zones: [],
    spawns: [],
    objectives: [],
    props: [],
    vehicleRefreshPoints: [],
    vehicleRefreshRules: [],
    updatedAt: Date.now(),
  }
}

export function createModeProfile(name = '新模式', id?: string): GameModeProfile {
  const now = Date.now()
  return {
    id: id ?? `mode_${now.toString(36)}`,
    name,
    description: '',
    maps: {},
    createdAt: now,
    updatedAt: now,
  }
}

function winnerDraftFromAttackDefense(source: ModeMapOverride): ModeMapOverride {
  return {
    ...structuredClone(source),
    notes: '胜者为王临时底稿：深复制对应游戏数据端的攻防数据，尚未进行胜者专属适配；后续编辑与攻防相互独立。',
  }
}

function skyportCommanderDraft(source?: ModeMapOverride): ModeMapOverride {
  const baseline = syncModeMapFromAttackDefense('skyport',
    skyportPcHotfix.commanderDraft.stages as unknown as StageConfig[],
    { skyport: skyportPcHotfix.commanderDraft.props as unknown as MapProp[] },
    { skyport: skyportPcHotfix.commanderDraft.deploy as unknown as Record<string, StageDeploy> })
  if (!source) return withSkyportPcHotfix({ ...baseline, notes: SKYPORT_PC_COMMANDER_NOTE }, 'winner-takes-all')
  const spawns = source.spawns.map((spawn) => {
    const original = baseline.spawns.find((item) => item.uid === spawn.uid && item.stageId === spawn.stageId && item.side === spawn.side)
    return original ? { ...spawn, deployVehicles: structuredClone(original.deployVehicles),
      vehicleDeploy: original.vehicleDeploy, vehicleCategories: [...original.vehicleCategories] } : structuredClone(spawn)
  })
  return withSkyportPcHotfix({ ...structuredClone(source), notes: SKYPORT_PC_COMMANDER_NOTE, spawns,
    vehicleRefreshPoints: [], vehicleRefreshRules: [] }, 'winner-takes-all')
}

/** Factory data only; the editor must not rebuild frozen rules from marker geometry. */
export function createAttackDefenseModeMap(mapId: string, platform: GameDataPlatform): ModeMapOverride {
  if (platform === 'mobile') return withFlashpointStageFour(withPhoneUpdate(mobileFactoryV79(mapId, 'attack-defense'), 'attack-defense'))
  if (mapId === 'brokentrack') return brokentrackModeDefaults('attack-defense', platform)
  if (platform === 'pc') {
    if (mapId === 'ascent') return ascentPcAttackDefenseDefaults()
    if (mapId === 'skyport') return skyportPcAttackDefenseDefaults()
    const snapshot = pcOrdinaryAttackDefenseDefaults(mapId)
    if (snapshot) return withFlashpointStageFour(snapshot)
  }
  return syncModeMapFromAttackDefense(mapId, stagesForPlatform(platform)[mapId] ?? [], propsForPlatform(platform), deployForPlatform(platform))
}

function mobileFactoryV79(mapId: string, mode: 'attack-defense' | 'winner-takes-all'): ModeMapOverride {
  if (mapId === 'brokentrack') return brokentrackModeDefaults(mode, 'mobile')
  if (mode === 'winner-takes-all') {
    const official = (mobileWinnerTakesAllOfficial.maps as unknown as Partial<Record<string, OfficialModeMapData>>)[mapId]
    return official ? withMobileClient(modeMapFromOfficial(mapId, official, true), mode)
      : winnerDraftFromAttackDefense(mobileFactoryV79(mapId, 'attack-defense'))
  }
  const base = syncModeMapFromAttackDefense(mapId, stagesForPlatform('mobile')[mapId] ?? [], propsForPlatform('mobile'), deployForPlatform('mobile'))
  return withMobileClient(base, mode)
}

function defaultStore(): ModeConfigStore {
  const attackDefense = createModeProfile('攻防模式', 'attack-defense')
  attackDefense.description = '内置攻防模式数据，可分别编辑 PC 端与移动端。'
  const pcMaps = Object.fromEntries(MAPS.map((map) => [map.id, createAttackDefenseModeMap(map.id, 'pc')]))
  const mobileMaps = Object.fromEntries(MAPS.map((map) => [map.id, createAttackDefenseModeMap(map.id, 'mobile')]))
  attackDefense.platformMaps = { pc: pcMaps, mobile: mobileMaps }
  attackDefense.maps = pcMaps
  const winner = createModeProfile('胜者为王', 'winner-takes-all')
  winner.description = winnerTakesAllOfficial.mode.description
  const winnerPcMaps = Object.fromEntries(
    MAPS.map((map) => {
      if (map.id === 'brokentrack') return [map.id, brokentrackModeDefaults('winner-takes-all', 'pc')]
      const official = (winnerTakesAllOfficial.maps as unknown as Partial<Record<string, OfficialModeMapData>>)[map.id]
      return [
        map.id,
        official
          ? withAscentPcZiplines(withPcAirSupplyStations(withTrenchPcWinnerData(withEmberPcWinnerS1Region(modeMapFromOfficial(map.id, official, true)))), 'winner-takes-all')
          : map.id === 'skyport'
            ? withSkyportPcWinnerVehicles(withPcAirSupplyStations(skyportCommanderDraft()))
            : winnerDraftFromAttackDefense(pcMaps[map.id]),
      ]
    }),
  )
  const winnerMobileMaps = Object.fromEntries(
    MAPS.map(({ id }) => [id, withPhoneUpdate(mobileFactoryV79(id, 'winner-takes-all'), 'winner-takes-all')]),
  )
  winner.maps = winnerPcMaps
  winnerPcMaps.ascent = withAscentPcData(winnerPcMaps.ascent)
  winnerPcMaps.ascent = withAscentPcWinnerDeployment(winnerPcMaps.ascent)
  winnerPcMaps.flashpoint = withFlashpointStageFour(withFlashpointPcWinnerData(winnerPcMaps.flashpoint))
  winnerMobileMaps.flashpoint = withFlashpointStageFour(winnerMobileMaps.flashpoint)
  winnerPcMaps.stormeye = withStormeyePcWinnerData(winnerPcMaps.stormeye)
  winnerPcMaps.ember = emberPcCommanderDefaults()
  winnerPcMaps.trench = trenchPcCommanderDefaults()
  winner.platformMaps = { pc: winnerPcMaps, mobile: winnerMobileMaps }
  return {
    version: MODE_STORAGE_VERSION,
    activeModeId: 'attack-defense',
    profiles: [attackDefense, winner],
  }
}

export interface OfficialModeMapData {
  stages: StageConfig[]
  props: MapProp[]
  deploy: Record<string, StageDeploy>
  vehicleRefreshPoints?: ModeVehicleRefreshPoint[]
  vehicleRefreshRules?: ModeVehicleRefreshRule[]
}

/** 配置校验使用的稳定问题码；运行时与正式导出共享这套语义。 */
export type ModeConfigIssueCode =
  | 'missing-capture-zone'
  | 'capture-zone-stage-mismatch'
  | 'capture-zone-objective-mismatch'
  | 'duplicate-uid'
  | 'invalid-zone-coordinates'
  | 'missing-refresh-point'

export interface ModeConfigIssue {
  mapId: string
  stageId: string
  entityUid: string
  code: ModeConfigIssueCode
  relatedUid?: string
  message: string
}

export interface RuntimeModeMapData {
  map: {
    stages: StageConfig[]
    props: MapProp[]
    deploy: Record<string, StageDeploy>
    vehicleRefreshPoints: Omit<ModeVehicleRefreshPoint, 'verification'>[]
    vehicleRefreshRules: Omit<ModeVehicleRefreshRule, 'verification'>[]
  }
  issues: ModeConfigIssue[]
}

/** 将正式版数据还原为模式地图；客户端区域覆盖仅用于内置初始化/迁移，用户导入沿用原坐标。 */
function modeMapFromOfficial(mapId: string, official: OfficialModeMapData, useClientRegions = false): ModeMapOverride {
  const stages = useClientRegions ? withEmberClientRegions(mapId, official.stages) : official.stages
  const refreshIds = new Set((official.vehicleRefreshPoints ?? []).map((point) => point.uid))
  for (const rule of official.vehicleRefreshRules ?? []) {
    if (rule.refreshPointUid && !refreshIds.has(rule.refreshPointUid)) throw new Error(`${mapId}：刷新规则关联的位置不存在。`)
  }
  const zones: ModeZone[] = []
  const spawns: ModeSpawnPoint[] = []
  const objectives: ModeObjectivePoint[] = []

  const addZone = (
    uid: string,
    stageId: string,
    name: string,
    kind: ModeZoneKind,
    color: string,
    points: [number, number][],
    role: ModeZoneRole,
    objectiveUid?: string,
  ) => {
    if (points.length < 3) return ''
    zones.push({
      uid,
      stageId,
      name,
      kind,
      role,
      objectiveUid,
      color,
      points: points.map((point) => [...point] as [number, number]),
      verification: 'confirmed',
    })
    return uid
  }

  for (const stage of stages) {
    if (stage.zone) addZone(`builtin_wta_${mapId}_${stage.id}_front`, stage.id, stage.zone.name, 'neutral', '#f4cf67', stage.zone.latlngs, 'frontline')
    addZone(`builtin_wta_${mapId}_${stage.id}_attack-base`, stage.id, `${stage.id} · 进攻方活动区`, 'own', '#01ff84', stage.attackBaseZone, 'attack-base')
    addZone(`builtin_wta_${mapId}_${stage.id}_defense-base`, stage.id, `${stage.id} · 防守方活动区`, 'enemy', '#e0453a', stage.defenseBaseZone, 'defense-base')

    stage.points.forEach((point, index) => {
      const objectiveUid = `builtin_wta_${mapId}_${stage.id}_objective-${index}`
      const captureZoneUid = addZone(
        `builtin_wta_${mapId}_${stage.id}_capture-${index}`,
        stage.id,
        `${stage.id} · ${point.name}占领区`,
        'neutral',
        '#f4cf67',
        point.capturable,
        'capture',
        objectiveUid,
      )
      objectives.push({
        uid: objectiveUid,
        stageId: stage.id,
        name: point.name,
        note: point.note,
        icon: point.icon,
        captureZoneUid,
        lat: point.lat,
        lng: point.lng,
        verification: 'confirmed',
      })
    })

    for (const side of SIDES) {
      // schemaVersion 2 直接使用固化复活点 UID；旧导入包仅在这里执行一次兼容转换。
      const legacyPoints = side === 'attack' ? stage.attackSpawns : stage.defenseSpawns
      const legacyNames = side === 'attack' ? stage.attackSpawnNames : stage.defenseSpawnNames
      const sourceSpawns = stage.spawns?.filter((spawn) => spawn.side === side) ?? legacyPoints.map((point, index) => ({
        uid: makeWinnerSpawnUid('pc', mapId, stage.id, side, point[0], point[1]),
        stageId: stage.id,
        name: legacyNames?.[index] || `${stage.id} · ${side === 'attack' ? '进攻方' : '防守方'}复活点 ${index + 1}`,
        side,
        lat: point[0],
        lng: point[1],
      }))
      const deployments = official.deploy[stage.id]?.[side] ?? []
      for (const vehicle of deployments) {
        const matches = sourceSpawns.filter((spawn) => vehicle.spawnUid ? vehicle.spawnUid === spawn.uid : vehicle.note === spawn.name)
        if (matches.length !== 1) throw new Error(`${mapId} ${stage.id} ${vehicle.name}：复活点关联缺失或不唯一，请修正后导入。`)
      }
      sourceSpawns.forEach((spawn) => {
        const deployVehicles = deployments
          .filter((vehicle) => vehicle.spawnUid ? vehicle.spawnUid === spawn.uid : vehicle.note === spawn.name)
          .map(({ note: _note, ...vehicle }) => {
            // 官方固化 JSON 可能保留抓取时的旧 iconUrl；统一通过当前载具目录重解析，
            // 确保图例资源迁移后（例如 AA 防空车）不会继续引用已删除的旧路径。
            return normalizeDeployVehicle(vehicle) ?? vehicle
          })
        spawns.push({
          uid: spawn.uid,
          stageId: stage.id,
          name: spawn.name,
          side,
          lat: spawn.lat,
          lng: spawn.lng,
          vehicleDeploy: deployVehicles.length > 0,
          vehicleCategories: [...new Set(deployVehicles.map((vehicle) => vehicle.category))],
          deployVehicles,
          verification: 'confirmed',
        })
      })
    }
  }

  const result: ModeMapOverride = {
    mapId,
    notes: ['内置数据：胜者为王（2026-08-21）。', useClientRegions && mapId === 'ember' ? EMBER_CLIENT_REGION_NOTE : ''].filter(Boolean).join('\n'),
    stages: stages.map((stage) => ({ id: stage.id, label: stage.label })),
    zones,
    spawns,
    objectives,
    props: official.props.map((prop, index) => ({
      uid: `builtin_wta_${mapId}_prop-${index}`,
      stageId: prop.stage || '*',
      name: prop.name,
      icon: prop.icon,
      lat: prop.lat,
      lng: prop.lng,
      ...(prop.zipline ? { zipline: { ...prop.zipline } } : {}),
      ...(prop.airSupply ? { airSupply: { ...prop.airSupply } } : {}),
      verification: 'confirmed',
    })),
    vehicleRefreshPoints: (official.vehicleRefreshPoints ?? []).map((point) => ({ ...point, verification: 'confirmed' })),
    vehicleRefreshRules: (official.vehicleRefreshRules ?? []).map((rule) => ({
      ...rule,
      trigger: { ...rule.trigger },
      vehicle: normalizeDeployVehicle(rule.vehicle) ?? { ...rule.vehicle },
      ...(rule.clientSpawner ? { clientSpawner: normalizeVehicleSpawnerInfo(rule.clientSpawner) } : {}),
      verification: 'confirmed',
    })),
    updatedAt: Date.now(),
  }
  return useClientRegions && mapId === 'ember' ? withEmberStageFourMap(result) : result
}

/**
 * 校验模式地图中的跨实体关联。
 *
 * 这层只读配置，不做修复、不抛异常，供运行时降级和正式导出共同使用。
 * 空的 captureZoneUid 表示该据点没有可绘制的占领区（例如官方阶段只保留
 * 据点标记），因此不是错误；一旦写入 UID，就必须在同阶段唯一有效。
 */
export function validateModeMapConfig(mapId: string, config: ModeMapOverride): ModeConfigIssue[] {
  const issues: ModeConfigIssue[] = []
  const push = (issue: Omit<ModeConfigIssue, 'mapId'>) => issues.push({ mapId, ...issue })

  const checkDuplicateUids = (items: Array<{ uid: string }>) => {
    const seen = new Set<string>()
    for (const item of items) {
      if (seen.has(item.uid)) {
        push({
          stageId: '',
          entityUid: item.uid,
          code: 'duplicate-uid',
          relatedUid: item.uid,
          message: `实体 UID “${item.uid}”重复。`,
        })
      }
      seen.add(item.uid)
    }
  }

  checkDuplicateUids(config.zones)
  checkDuplicateUids(config.objectives)
  checkDuplicateUids(config.spawns)
  checkDuplicateUids(config.props)
  checkDuplicateUids(config.vehicleRefreshPoints)
  checkDuplicateUids(config.vehicleRefreshRules)

  const zoneByUid = new Map<string, ModeZone>()
  for (const zone of config.zones) {
    if (zone.points.length < 3 || zone.points.some(([lat, lng]) => !Number.isFinite(lat) || !Number.isFinite(lng))) {
      push({
        stageId: zone.stageId,
        entityUid: zone.uid,
        code: 'invalid-zone-coordinates',
        message: `区域“${zone.name}”的坐标无效，运行时将跳过该区域。`,
      })
    }
    if (!zoneByUid.has(zone.uid)) zoneByUid.set(zone.uid, zone)
  }

  for (const point of config.objectives) {
    if (!point.captureZoneUid) continue
    const zone = zoneByUid.get(point.captureZoneUid)
    if (!zone) {
      push({
        stageId: point.stageId,
        entityUid: point.uid,
        code: 'missing-capture-zone',
        relatedUid: point.captureZoneUid,
        message: `据点“${point.name}”关联的占领区不存在。`,
      })
      continue
    }
    if (zone.stageId !== point.stageId) {
      push({
        stageId: point.stageId,
        entityUid: point.uid,
        code: 'capture-zone-stage-mismatch',
        relatedUid: zone.uid,
        message: `据点“${point.name}”关联了 ${zone.stageId} 的占领区，当前阶段为 ${point.stageId}。`,
      })
      continue
    }
    if (zone.role !== 'capture' || zone.objectiveUid && zone.objectiveUid !== point.uid) {
      push({
        stageId: point.stageId,
        entityUid: point.uid,
        code: 'capture-zone-objective-mismatch',
        relatedUid: zone.uid,
        message: `据点“${point.name}”关联的区域不是唯一对应的占领区。`,
      })
    }
  }

  const refreshPointUids = new Set(config.vehicleRefreshPoints.map((point) => point.uid))
  for (const rule of config.vehicleRefreshRules) {
    if (!rule.refreshPointUid || refreshPointUids.has(rule.refreshPointUid)) continue
    push({
      stageId: '',
      entityUid: rule.uid,
      code: 'missing-refresh-point',
      relatedUid: rule.refreshPointUid,
      message: `刷新规则“${rule.vehicle.name}”关联的位置不存在。`,
    })
  }

  return issues
}

export function syncModeMapFromAttackDefense(
  mapId: string,
  stages: StageConfig[],
  propsByMap: Record<string, MapProp[]> = MAP_PROPS,
  deployByMap: Record<string, Record<string, StageDeploy>> = DEPLOY_BY_MAP,
): ModeMapOverride {
  const zones: ModeZone[] = []
  const spawns: ModeSpawnPoint[] = []
  const objectives: ModeObjectivePoint[] = []

  const asModeVehicle = (entry: DeployVehicleEntry): ModeDeployVehicle => normalizeDeployVehicle(entry) ?? ({
    name: entry.name,
    icon: entry.icon,
    iconUrl: entry.iconUrl,
    legendKey: entry.legendKey,
    badge: entry.badge,
    category: entry.category,
    cd: entry.cd,
    num: entry.num,
    deployCount: normalizeDeploymentCount(entry.deployCount),
    allowTeammate: entry.allowTeammate,
  })

  for (const stage of stages) {
    const addZone = (
      suffix: string,
      name: string,
      kind: ModeZoneKind,
      color: string,
      points: [number, number][],
      role: ModeZoneRole,
      objectiveUid?: string,
    ) => {
      if (points.length < 3) return ''
      const uid = `sync_${mapId}_${stage.id}_${suffix}`
      zones.push({
        uid,
        stageId: stage.id,
        name,
        kind,
        role,
        objectiveUid,
        color,
        points: points.map((point) => [...point] as [number, number]),
        verification: 'confirmed',
      })
      return uid
    }

    if (stage.zone) addZone('front', `${stage.id} · ${stage.zone.name || stage.label}`, 'neutral', '#f4cf67', stage.zone.latlngs, 'frontline')
    addZone('attack-base', `${stage.id} · 进攻方活动区`, 'own', '#01ff84', stage.attackBaseZone, 'attack-base')
    addZone('defense-base', `${stage.id} · 防守方活动区`, 'enemy', '#e0453a', stage.defenseBaseZone, 'defense-base')
    stage.points.forEach((point, index) => {
      const objectiveUid = `sync_${mapId}_${stage.id}_objective-${index}`
      const captureZoneUid = addZone(
        `point-${index}`,
        `${stage.id} · ${point.name}占领区`,
        'neutral',
        '#f4cf67',
        point.capturable,
        'capture',
        objectiveUid,
      )
      objectives.push({
        uid: objectiveUid,
        stageId: stage.id,
        name: point.name,
        note: point.note,
        icon: point.icon,
        captureZoneUid,
        lat: point.lat,
        lng: point.lng,
        verification: 'confirmed',
      })
    })

    stage.spawns.forEach((spawn) => {
      const deployVehicles = (deployByMap[mapId]?.[stage.id]?.[spawn.side] ?? [])
        .filter((vehicle) => vehicle.spawnUid === spawn.uid)
        .map(asModeVehicle)
      spawns.push({
        uid: spawn.uid,
        stageId: stage.id,
        name: spawn.name,
        side: spawn.side,
        lat: spawn.lat,
        lng: spawn.lng,
        vehicleDeploy: deployVehicles.length > 0,
        vehicleCategories: [...new Set(deployVehicles.map((vehicle) => vehicle.category))],
        deployVehicles,
        verification: 'confirmed',
      })
    })
  }

  const propKeys = new Set<string>()
  const props: ModeMapProp[] = []
  for (const prop of propsByMap[mapId] ?? []) {
    const key = `${prop.stage}:${prop.name}:${prop.icon}:${prop.lat}:${prop.lng}:${prop.zipline?.lineId ?? ''}:${prop.zipline?.endpoint ?? ''}`
    if (propKeys.has(key)) continue
    propKeys.add(key)
    props.push({
      uid: `sync_${mapId}_prop-${props.length}`,
      stageId: prop.stage || '*',
      name: prop.name,
      icon: prop.icon,
      lat: prop.lat,
      lng: prop.lng,
      ...(prop.zipline ? { zipline: { ...prop.zipline } } : {}),
      ...(prop.airSupply ? { airSupply: { ...prop.airSupply } } : {}),
      verification: 'confirmed',
    })
  }

  const result: ModeMapOverride = {
    mapId,
    notes: ['已从对应游戏数据端的攻防模式同步。', mapId === 'ember' ? EMBER_CLIENT_REGION_NOTE : ''].filter(Boolean).join('\n'),
    stages: stages.map((stage) => ({ id: stage.id, label: stage.label })),
    zones,
    spawns,
    objectives,
    props,
    vehicleRefreshPoints: [],
    vehicleRefreshRules: [],
    updatedAt: Date.now(),
  }
  return mapId === 'ember' ? withEmberStageFourMap(result) : result
}

function finitePoint(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const lat = Number(value[0])
  const lng = Number(value[1])
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null
}

function normalizeZone(value: unknown): ModeZone | null {
  if (!value || typeof value !== 'object') return null
  const zone = value as Partial<ModeZone>
  const points = Array.isArray(zone.points)
    ? zone.points.map(finitePoint).filter((point): point is [number, number] => point != null)
    : []
  if (typeof zone.uid !== 'string' || points.length < 3) return null
  return {
    uid: zone.uid,
    stageId: typeof zone.stageId === 'string' && zone.stageId ? zone.stageId : 'S1',
    name: typeof zone.name === 'string' && zone.name.trim() ? zone.name : '未命名区域',
    kind: ZONE_KINDS.includes(zone.kind as ModeZoneKind) ? (zone.kind as ModeZoneKind) : 'neutral',
    role: ZONE_ROLES.includes(zone.role as ModeZoneRole)
      ? (zone.role as ModeZoneRole)
      : zone.name?.includes('进攻方活动区')
        ? 'attack-base'
        : zone.name?.includes('防守方活动区')
          ? 'defense-base'
          : zone.name?.includes('占领区')
            ? 'capture'
            : 'custom',
    objectiveUid: typeof zone.objectiveUid === 'string' ? zone.objectiveUid : undefined,
    color: typeof zone.color === 'string' && zone.color ? zone.color : '#f4cf67',
    points,
    verification: VERIFICATIONS.includes(zone.verification as ModeConfigVerification)
      ? (zone.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeSpawn(value: unknown): ModeSpawnPoint | null {
  if (!value || typeof value !== 'object') return null
  const spawn = value as Partial<ModeSpawnPoint>
  const lat = Number(spawn.lat)
  const lng = Number(spawn.lng)
  if (typeof spawn.uid !== 'string' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    uid: spawn.uid,
    stageId: typeof spawn.stageId === 'string' && spawn.stageId ? spawn.stageId : 'S1',
    name: typeof spawn.name === 'string' && spawn.name.trim() ? spawn.name : '未命名复活点',
    side: SIDES.includes(spawn.side as Side) ? (spawn.side as Side) : 'attack',
    lat,
    lng,
    vehicleDeploy: Boolean(spawn.vehicleDeploy),
    vehicleCategories: Array.isArray(spawn.vehicleCategories)
      ? spawn.vehicleCategories.filter((category): category is VehicleCategory =>
          VEHICLE_CATEGORIES.includes(category as VehicleCategory),
        )
      : [],
    deployVehicles: Array.isArray(spawn.deployVehicles)
      ? spawn.deployVehicles.map(normalizeDeployVehicle).filter((vehicle): vehicle is ModeDeployVehicle => vehicle != null)
      : [],
    verification: VERIFICATIONS.includes(spawn.verification as ModeConfigVerification)
      ? (spawn.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeDeployVehicle(value: unknown): ModeDeployVehicle | null {
  if (!value || typeof value !== 'object') return null
  const vehicle = value as Partial<ModeDeployVehicle>
  if (typeof vehicle.name !== 'string' || typeof vehicle.icon !== 'string') return null
  const category = VEHICLE_CATEGORIES.includes(vehicle.category as VehicleCategory)
    ? (vehicle.category as VehicleCategory)
    : 'recon'
  // 旧胜者数据曾把“轻型坦克”的 deploy key 误写成主战坦克。名称在这里
  // 仅用于纠正这一已知坏数据，之后统一以稳定图标键解析载具身份。
  const canonicalIcon = vehicle.name === '轻型坦克' ? 'qxtk' : vehicle.icon
  // 图例资源会持续更新；载入固化数据或旧存档时按 deploy key 重新解析，
  // 避免刷新规则永久保留导入当时的旧 base64 / deploy 图标。
  const currentCatalogVehicle = DEPLOY_VEHICLE_CATALOG.find((entry) => entry.icon === canonicalIcon)
    ?? DEPLOY_VEHICLE_CATALOG.find((entry) => entry.name === vehicle.name)
  const storedIconUrl = typeof vehicle.iconUrl === 'string' ? vehicle.iconUrl : localDeployIconUrl(canonicalIcon)
  const iconUrl = currentCatalogVehicle?.iconUrl
    ?? (vehicle.icon === 'ucb9597' && storedIconUrl.endsWith('.png')
      ? localDeployIconUrl(vehicle.icon)
      : storedIconUrl)
  const deployPositions = normalizeVehicleDeployPositions(vehicle.deployPositions)
  return {
    // 合并官方旧字段“轻型坦克”和正式字段 GTQ-35轻型坦克。
    name: currentCatalogVehicle?.name ?? vehicle.name,
    icon: currentCatalogVehicle?.icon ?? canonicalIcon,
    iconUrl,
    legendKey: typeof vehicle.legendKey === 'string' ? vehicle.legendKey : undefined,
    badge: typeof vehicle.badge === 'string' && vehicle.badge ? vehicle.badge : vehicle.name.slice(0, 1),
    category,
    cd: Number.isFinite(vehicle.cd) ? Number(vehicle.cd) : 0,
    ...(vehicle.cooldownKnown === false ? { cooldownKnown: false } : {}),
    num: Number.isFinite(vehicle.num) ? Number(vehicle.num) : 1,
    deployCount: normalizeDeploymentCount(vehicle.deployCount),
    ...(vehicle.deployCountKnown === false ? { deployCountKnown: false } : {}),
    ...(deployPositions ? { deployPositions } : {}),
    allowTeammate: Boolean(vehicle.allowTeammate),
    ...(vehicle.clientSpawner ? { clientSpawner: normalizeVehicleSpawnerInfo(vehicle.clientSpawner) } : {}),
  }
}

function normalizeObjective(value: unknown): ModeObjectivePoint | null {
  if (!value || typeof value !== 'object') return null
  const point = value as Partial<ModeObjectivePoint>
  const lat = Number(point.lat)
  const lng = Number(point.lng)
  if (typeof point.uid !== 'string' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    uid: point.uid,
    stageId: typeof point.stageId === 'string' && point.stageId ? point.stageId : 'S1',
    name: typeof point.name === 'string' && point.name.trim() ? point.name : '未命名据点',
    note: typeof point.note === 'string' ? point.note : '',
    icon: typeof point.icon === 'string' && point.icon ? point.icon : 'q_jd_a',
    captureZoneUid: typeof point.captureZoneUid === 'string' ? point.captureZoneUid : '',
    lat,
    lng,
    verification: VERIFICATIONS.includes(point.verification as ModeConfigVerification)
      ? (point.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeProp(value: unknown): ModeMapProp | null {
  if (!value || typeof value !== 'object') return null
  const prop = value as Partial<ModeMapProp>
  const lat = Number(prop.lat)
  const lng = Number(prop.lng)
  if (typeof prop.uid !== 'string' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const zipline = normalizeZiplineEndpoint(prop.zipline)
  const airSupply = normalizeAirSupplyInfo(prop.airSupply)
  return {
    uid: prop.uid,
    stageId: typeof prop.stageId === 'string' && prop.stageId ? prop.stageId : '*',
    name: typeof prop.name === 'string' && prop.name.trim() ? prop.name : '未命名道具',
    icon: typeof prop.icon === 'string' && prop.icon ? prop.icon : 'q_gddyx',
    lat,
    lng,
    ...(zipline ? { zipline } : {}),
    ...(airSupply ? { airSupply } : {}),
    verification: VERIFICATIONS.includes(prop.verification as ModeConfigVerification)
      ? (prop.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeVehicleRefreshPoint(value: unknown): ModeVehicleRefreshPoint | null {
  if (!value || typeof value !== 'object') return null
  const point = value as Partial<ModeVehicleRefreshPoint>
  const lat = Number(point.lat)
  const lng = Number(point.lng)
  if (typeof point.uid !== 'string' || !point.uid || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    uid: point.uid,
    name: typeof point.name === 'string' && point.name.trim() ? point.name.trim() : '载具刷新位置',
    lat,
    lng,
    verification: VERIFICATIONS.includes(point.verification as ModeConfigVerification)
      ? (point.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeVehicleRefreshRule(value: unknown): ModeVehicleRefreshRule | null {
  if (!value || typeof value !== 'object') return null
  const rule = value as Partial<ModeVehicleRefreshRule>
  const trigger = rule.trigger && typeof rule.trigger === 'object' ? rule.trigger : null
  let triggerType = trigger && VEHICLE_REFRESH_TRIGGER_TYPES.includes(trigger.type as ModeVehicleRefreshTriggerType)
    ? (trigger.type as ModeVehicleRefreshTriggerType)
    : null
  const vehicle = normalizeDeployVehicle(rule.vehicle)
  if (typeof rule.uid !== 'string' || !rule.uid || !trigger || !triggerType || !vehicle) return null
  // 兼容编辑器旧版本把“100兵力”误判成 map-event 的数据。
  const legacyTickets = triggerType === 'map-event'
    ? String(trigger.value ?? '').trim().match(/^(?:兵力\s*)?(\d+)\s*兵力$/)
    : null
  if (legacyTickets) triggerType = 'tickets'
  const triggerValue = legacyTickets
    ? Number(legacyTickets[1])
    : triggerType === 'tickets' || triggerType === 'objective-countdown'
    ? Number(trigger.value)
    : String(trigger.value ?? '')
  if ((typeof triggerValue === 'number' && !Number.isFinite(triggerValue)) || triggerValue === '') return null
  return {
    uid: rule.uid,
    objective: typeof rule.objective === 'string' && rule.objective.trim() ? rule.objective.trim().toUpperCase() : '?',
    side: SIDES.includes(rule.side as Side) ? (rule.side as Side) : 'attack',
    action: rule.action === 'disable' ? 'disable' : 'refresh',
    trigger: { type: triggerType, value: triggerValue },
    vehicle,
    quantity: Number.isFinite(rule.quantity) ? Math.max(1, Number(rule.quantity)) : 1,
    refreshPointUid: typeof rule.refreshPointUid === 'string' ? rule.refreshPointUid : '',
    note: typeof rule.note === 'string' ? rule.note : '',
    ...(rule.clientSpawner ? { clientSpawner: normalizeVehicleSpawnerInfo(rule.clientSpawner) } : {}),
    verification: VERIFICATIONS.includes(rule.verification as ModeConfigVerification)
      ? (rule.verification as ModeConfigVerification)
      : 'draft',
  }
}

function normalizeMapOverride(mapId: string, value: unknown): ModeMapOverride {
  if (!value || typeof value !== 'object') return emptyModeMapOverride(mapId)
  const map = value as Partial<ModeMapOverride>
  const zones = Array.isArray(map.zones)
    ? map.zones.map(normalizeZone).filter((zone): zone is ModeZone => zone != null)
    : []
  const objectives = Array.isArray(map.objectives)
    ? map.objectives.map(normalizeObjective).filter((point): point is ModeObjectivePoint => point != null)
    : []
  const propKeys = new Set<string>()
  const props = (Array.isArray(map.props)
    ? map.props.map(normalizeProp).filter((prop): prop is ModeMapProp => prop != null)
    : []).filter((prop) => {
      const key = `${prop.stageId}:${prop.name}:${prop.icon}:${prop.lat}:${prop.lng}:${prop.zipline?.lineId ?? ''}:${prop.zipline?.endpoint ?? ''}`
      if (propKeys.has(key)) return false
      propKeys.add(key)
      return true
    })
  const fallbackStages = (STAGES_BY_MAP[mapId] ?? []).map((stage) => ({ id: stage.id, label: stage.label }))
  const stageIds = new Set<string>()
  const stages: ModeStageDefinition[] = Array.isArray(map.stages)
    ? map.stages.flatMap((value) => {
        if (!value || typeof value !== 'object') return []
        const stage = value as Partial<ModeStageDefinition>
        const id = typeof stage.id === 'string' ? stage.id.trim().toUpperCase() : ''
        if (!id || stageIds.has(id)) return []
        stageIds.add(id)
        return [{ id, label: typeof stage.label === 'string' && stage.label.trim() ? stage.label.trim() : `阶段 ${id}` }]
      })
    : fallbackStages
  if (stages.length === 0) stages.push({ id: 'S1', label: '第一阶段' })
  for (const point of objectives) {
    let zone = zones.find((item) => item.uid === point.captureZoneUid && item.stageId === point.stageId)
    if (!zone) {
      const candidates = zones.filter((item) => item.stageId === point.stageId && item.role === 'capture'
        && (item.objectiveUid === point.uid || item.name === `${point.stageId} · ${point.name}占领区`))
      if (candidates.length === 1) zone = candidates[0]
    }
    if (!zone) continue
    point.captureZoneUid = zone.uid
    zone.role = 'capture'
    zone.objectiveUid = point.uid
  }
  return {
    mapId,
    notes: typeof map.notes === 'string' ? map.notes : '',
    stages,
    zones,
    spawns: Array.isArray(map.spawns)
      ? map.spawns.map(normalizeSpawn).filter((spawn): spawn is ModeSpawnPoint => spawn != null)
      : [],
    objectives,
    props,
    vehicleRefreshPoints: Array.isArray(map.vehicleRefreshPoints)
      ? map.vehicleRefreshPoints.map(normalizeVehicleRefreshPoint).filter((point): point is ModeVehicleRefreshPoint => point != null)
      : [],
    vehicleRefreshRules: Array.isArray(map.vehicleRefreshRules)
      ? map.vehicleRefreshRules.map(normalizeVehicleRefreshRule).filter((rule): rule is ModeVehicleRefreshRule => rule != null)
      : [],
    updatedAt: Number.isFinite(map.updatedAt) ? Number(map.updatedAt) : Date.now(),
  }
}

function normalizeProfile(value: unknown): GameModeProfile | null {
  if (!value || typeof value !== 'object') return null
  const profile = value as Partial<GameModeProfile>
  if (typeof profile.id !== 'string' || !profile.id || typeof profile.name !== 'string') return null
  const maps: Record<string, ModeMapOverride> = {}
  if (profile.maps && typeof profile.maps === 'object') {
    for (const [mapId, map] of Object.entries(profile.maps)) maps[mapId] = normalizeMapOverride(mapId, map)
  }
  const platformMaps = profile.platformMaps && typeof profile.platformMaps === 'object'
    ? Object.fromEntries((['pc', 'mobile'] as const).flatMap((platform) => {
        const source = profile.platformMaps?.[platform]
        if (!source || typeof source !== 'object') return []
        return [[platform, Object.fromEntries(Object.entries(source).map(([mapId, map]) => [mapId, normalizeMapOverride(mapId, map)]))]]
      })) as GameModeProfile['platformMaps']
    : undefined
  const now = Date.now()
  return {
    id: profile.id,
    name: profile.name.trim() || '未命名模式',
    description: typeof profile.description === 'string' ? profile.description : '',
    maps,
    platformMaps,
    createdAt: Number.isFinite(profile.createdAt) ? Number(profile.createdAt) : now,
    updatedAt: Number.isFinite(profile.updatedAt) ? Number(profile.updatedAt) : now,
  }
}

export function normalizeModeConfigStore(value: unknown): ModeConfigStore | null {
  if (!value || typeof value !== 'object') return null
  const store = value as Partial<ModeConfigStore>
  const sourceVersion = Number((value as { version?: unknown }).version ?? 1)
  // An older window must not normalize and echo a newer editor's data.
  if (!Number.isSafeInteger(sourceVersion) || sourceVersion < 1 || sourceVersion > MODE_STORAGE_VERSION) return null
  const profiles = Array.isArray(store.profiles)
    ? store.profiles.map(normalizeProfile).filter((profile): profile is GameModeProfile => profile != null)
    : []
  if (profiles.length === 0) return null
  let attackDefense = profiles.find((profile) => profile.id === 'attack-defense')
  if (!attackDefense) {
    attackDefense = createModeProfile('攻防模式', 'attack-defense')
    profiles.unshift(attackDefense)
  }
  if (!attackDefense.platformMaps?.pc || !attackDefense.platformMaps?.mobile) {
    const pcMaps = attackDefense.platformMaps?.pc ?? (Object.keys(attackDefense.maps).length > 0 ? attackDefense.maps : Object.fromEntries(MAPS.map((map) => [map.id, syncModeMapFromAttackDefense(map.id, stagesForPlatform('pc')[map.id] ?? [], propsForPlatform('pc'), deployForPlatform('pc'))])))
    const mobileMaps = attackDefense.platformMaps?.mobile ?? Object.fromEntries(MAPS.map((map) => [map.id, syncModeMapFromAttackDefense(map.id, stagesForPlatform('mobile')[map.id] ?? [], propsForPlatform('mobile'), deployForPlatform('mobile'))]))
    attackDefense.platformMaps = { pc: pcMaps, mobile: mobileMaps }
    attackDefense.maps = pcMaps
  }
  // v26 固化 2026-08-27“烬区 / 堑壕战·攻防·PC端”完整单图数据。
  // 仅更新 PC 数据端，移动端继续使用其独立快照与官方手游数据。
  if (sourceVersion < 26) {
    const pcMaps = attackDefense.platformMaps!.pc!
    for (const mapId of ['ember', 'trench']) {
      pcMaps[mapId] = syncModeMapFromAttackDefense(
        mapId,
        stagesForPlatform('pc')[mapId] ?? [],
        propsForPlatform('pc'),
        deployForPlatform('pc'),
      )
    }
    attackDefense.maps = pcMaps
  }
  // v30 将“烬区·胜者为王·PE端”的地图内容同步到“烬区·攻防·PE端”。
  // 胜者专属刷新载具不属于攻防数据；移动端攻防固化源已显式清空
  // vehicleRefreshPoints / vehicleRefreshRules，因此此处完整替换不会误带刷新规则。
  if (sourceVersion < 30) {
    const mobileMaps = attackDefense.platformMaps!.mobile!
    mobileMaps.ember = syncModeMapFromAttackDefense(
      'ember',
      stagesForPlatform('mobile').ember ?? [],
      propsForPlatform('mobile'),
      deployForPlatform('mobile'),
    )
    attackDefense.platformMaps = { ...attackDefense.platformMaps, mobile: mobileMaps }
    attackDefense.maps = attackDefense.platformMaps.pc!
    attackDefense.updatedAt = Date.now()
  }
  // v32 固化 2026-08-27“烬区·攻防·PE端”独立官方数据。
  // 完整替换该单图，确保不会混入胜者为王专属的刷新载具与规则。
  if (sourceVersion < 32) {
    const mobileMaps = attackDefense.platformMaps!.mobile!
    mobileMaps.ember = syncModeMapFromAttackDefense(
      'ember',
      stagesForPlatform('mobile').ember ?? [],
      propsForPlatform('mobile'),
      deployForPlatform('mobile'),
    )
    attackDefense.platformMaps = { ...attackDefense.platformMaps, mobile: mobileMaps }
    attackDefense.maps = attackDefense.platformMaps.pc!
    attackDefense.updatedAt = Date.now()
  }
  // v18 从腾讯官方 map_dg.js 的 init 数据补回断轨 S4 守方活动区。
  // 两个游戏数据端的官方边界一致；仅替换该区域，保留其他已有编辑。
  if (sourceVersion < 18) {
    for (const gameDataPlatform of ['pc', 'mobile'] as const) {
      const platformMaps = attackDefense.platformMaps?.[gameDataPlatform]
      const current = platformMaps?.brokentrack
      if (!platformMaps || !current) continue
      const builtin = syncModeMapFromAttackDefense(
        'brokentrack',
        stagesForPlatform(gameDataPlatform).brokentrack ?? [],
        propsForPlatform(gameDataPlatform),
        deployForPlatform(gameDataPlatform),
      )
      const correctedZone = builtin.zones.find((zone) => zone.stageId === 'S4' && zone.role === 'defense-base')
      if (!correctedZone) continue
      const hasZone = current.zones.some((zone) => zone.stageId === 'S4' && zone.role === 'defense-base')
      platformMaps.brokentrack = {
        ...current,
        zones: hasZone
          ? current.zones.map((zone) => zone.stageId === 'S4' && zone.role === 'defense-base' ? correctedZone : zone)
          : [...current.zones, correctedZone],
        updatedAt: Date.now(),
      }
    }
    attackDefense.maps = attackDefense.platformMaps!.pc!
  }
  // v20 修复移动端攻防载具部署表被局部官方数据整体覆盖的问题。只为原本
  // 没有部署数据的内置复活点补回载具，保留用户在编辑器中的其他修改。
  if (sourceVersion < 20) {
    const mobileMaps = attackDefense.platformMaps?.mobile ?? {}
    for (const map of MAPS) {
      const builtin = syncModeMapFromAttackDefense(
        map.id,
        stagesForPlatform('mobile')[map.id] ?? [],
        propsForPlatform('mobile'),
        deployForPlatform('mobile'),
      )
      const current = mobileMaps[map.id]
      if (!current) {
        mobileMaps[map.id] = builtin
        continue
      }
      const builtinSpawns = new Map(builtin.spawns.map((spawn) => [spawn.uid, spawn]))
      let changed = false
      const spawns = current.spawns.map((spawn) => {
        const source = builtinSpawns.get(spawn.uid)
        if (!source) return spawn
        const generatedName = /^S\d+ · (?:进攻方|防守方)复活点 \d+$/.test(spawn.name)
        const restoreName = (!spawn.name.trim() || generatedName) && source.name !== spawn.name
        const restoreVehicles = spawn.deployVehicles.length === 0 && source.deployVehicles.length > 0
        if (!restoreName && !restoreVehicles) return spawn
        changed = true
        return {
          ...spawn,
          name: restoreName ? source.name : spawn.name,
          vehicleDeploy: restoreVehicles ? source.vehicleDeploy : spawn.vehicleDeploy,
          vehicleCategories: restoreVehicles ? [...source.vehicleCategories] : spawn.vehicleCategories,
          deployVehicles: restoreVehicles ? source.deployVehicles.map((vehicle) => ({ ...vehicle })) : spawn.deployVehicles,
        }
      })
      if (changed) mobileMaps[map.id] = { ...current, spawns, updatedAt: Date.now() }
    }
    attackDefense.platformMaps = { ...attackDefense.platformMaps, mobile: mobileMaps }
    attackDefense.maps = attackDefense.platformMaps.pc!
  }
  // v21 统一正式攻防与模式编辑器的复活点身份，并把部署载具外键由名称迁移为 UID。
  // 用户修改过的显示名称、坐标、区域等继续保留；仅替换可识别的内置复活点 UID，
  // 并补齐此前因名称不一致或跨阶段继承而缺失的官方载具。
  if (sourceVersion < 21) {
    for (const gameDataPlatform of ['pc', 'mobile'] as const) {
      const platformMaps = attackDefense.platformMaps?.[gameDataPlatform]
      if (!platformMaps) continue
      for (const map of MAPS) {
        const builtin = syncModeMapFromAttackDefense(
          map.id,
          stagesForPlatform(gameDataPlatform)[map.id] ?? [],
          propsForPlatform(gameDataPlatform),
          deployForPlatform(gameDataPlatform),
        )
        const current = platformMaps[map.id]
        if (!current) {
          platformMaps[map.id] = builtin
          continue
        }
        const usedBuiltin = new Set<string>()
        const migrated = current.spawns.map((spawn) => {
          const sameSideStage = builtin.spawns.filter((candidate) => candidate.stageId === spawn.stageId && candidate.side === spawn.side)
          const coordinateMatch = sameSideStage.find((candidate) => Math.abs(candidate.lat - spawn.lat) < 0.001 && Math.abs(candidate.lng - spawn.lng) < 0.001)
          const legacyIndex = spawn.uid.match(/(?:attack|defense)-spawn-(\d+)$/)?.[1]
          const indexMatch = legacyIndex == null ? undefined : sameSideStage[Number(legacyIndex)]
          const source = builtin.spawns.find((candidate) => candidate.uid === spawn.uid) ?? coordinateMatch ?? indexMatch
          if (!source) return spawn
          usedBuiltin.add(source.uid)
          const vehicleKeys = new Set(spawn.deployVehicles.map((vehicle) => `${vehicle.name}:${vehicle.icon}`))
          const missingVehicles = source.deployVehicles.filter((vehicle) => !vehicleKeys.has(`${vehicle.name}:${vehicle.icon}`))
          const deployVehicles = [...spawn.deployVehicles, ...missingVehicles.map((vehicle) => ({ ...vehicle }))]
          return {
            ...spawn,
            uid: source.uid,
            vehicleDeploy: spawn.vehicleDeploy || deployVehicles.length > 0,
            vehicleCategories: [...new Set(deployVehicles.map((vehicle) => vehicle.category))],
            deployVehicles,
          }
        })
        const added = builtin.spawns.filter((spawn) => !usedBuiltin.has(spawn.uid))
        platformMaps[map.id] = {
          ...current,
          spawns: [...migrated, ...added.map((spawn) => ({ ...spawn, deployVehicles: spawn.deployVehicles.map((vehicle) => ({ ...vehicle })) }))],
          updatedAt: Date.now(),
        }
      }
    }
    attackDefense.maps = attackDefense.platformMaps!.pc!
  }
  // v13 同步官方断层复活点与克劳狄斗兽场密集阵，PC/移动端官方数据一致。
  if (sourceVersion < 13) {
    const platformMaps = attackDefense.platformMaps!
    const pcMaps = platformMaps.pc!
    const mobileMaps = platformMaps.mobile!
    for (const mapId of ['fault', 'colosseum']) {
      pcMaps[mapId] = syncModeMapFromAttackDefense(mapId, stagesForPlatform('pc')[mapId] ?? [], propsForPlatform('pc'), deployForPlatform('pc'))
      mobileMaps[mapId] = syncModeMapFromAttackDefense(
        mapId,
        stagesForPlatform('mobile')[mapId] ?? [],
        propsForPlatform('mobile'),
        deployForPlatform('mobile'),
      )
    }
    attackDefense.maps = pcMaps
  }
  // v11 固化“烬区·攻防·移动端”编辑数据。仅覆盖移动端烬区，PC端及其他地图保持不变。
  if (sourceVersion < 11) {
    const mobileMaps = attackDefense.platformMaps?.mobile ?? {}
    attackDefense.platformMaps = {
      ...attackDefense.platformMaps,
      mobile: {
        ...mobileMaps,
        ember: syncModeMapFromAttackDefense(
          'ember',
          stagesForPlatform('mobile').ember ?? [],
          propsForPlatform('mobile'),
          deployForPlatform('mobile'),
        ),
      },
    }
  }
  const activeModeId =
    store.activeModeId === 'attack-defense' || profiles.some((profile) => profile.id === store.activeModeId)
      ? String(store.activeModeId)
      : 'attack-defense'
  const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
  if (winner) {
    for (const map of MAPS) {
      // v5 首次固化“攀升·胜者为王”正式数据；迁移完成后继续保留用户后续修改。
      if (map.id === 'ascent' && sourceVersion < 5) {
        winner.maps.ascent = modeMapFromOfficial('ascent', winnerTakesAllOfficial.maps.ascent as unknown as OfficialModeMapData)
        continue
      }
      // v6 首次固化“烬区·胜者为王”正式数据；不重复覆盖已固化的攀升。
      if (map.id === 'ember' && sourceVersion < 6) {
        winner.maps.ember = modeMapFromOfficial('ember', winnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData)
        continue
      }
      // v7 更新“攀升·胜者为王”正式数据；仅覆盖该内置地图，保留烬区与其他模式配置。
      if (map.id === 'ascent' && sourceVersion < 7) {
        winner.maps.ascent = modeMapFromOfficial('ascent', winnerTakesAllOfficial.maps.ascent as unknown as OfficialModeMapData)
        continue
      }
      // v8 再次发布 2026-08-14 攀升数据，确保已经写入 v7 的安装用户
      // 也能获得 S1 守方复活点新增的 M1A4 主战坦克。
      if (map.id === 'ascent' && sourceVersion < 8) {
        winner.maps.ascent = modeMapFromOfficial('ascent', winnerTakesAllOfficial.maps.ascent as unknown as OfficialModeMapData)
        continue
      }
      // 更早的旧格式仍需补齐其他地图；已有数据在本轮只迁移对应新增地图。
      if (sourceVersion < 4 || !winner.maps[map.id]) {
        winner.maps[map.id] = syncModeMapFromAttackDefense(map.id, stagesForPlatform('pc')[map.id] ?? [], propsForPlatform('pc'), deployForPlatform('pc'))
      }
    }
    // v12 固化全部地图的胜者为王载具刷新数据。仅同步刷新位置和规则，
    // 保留用户对阶段、区域、复活点、据点及地图道具的已有编辑。
    if (sourceVersion < 12) {
      for (const map of MAPS) {
        const official = (winnerTakesAllOfficial.maps as unknown as Partial<Record<string, OfficialModeMapData>>)[map.id]
        if (!official) continue
        const current = winner.maps[map.id] ?? modeMapFromOfficial(map.id, official)
        const builtin = modeMapFromOfficial(map.id, official)
        winner.maps[map.id] = {
          ...current,
          vehicleRefreshPoints: builtin.vehicleRefreshPoints,
          vehicleRefreshRules: builtin.vehicleRefreshRules,
          updatedAt: Date.now(),
        }
      }
    }
    // v14 更新“烬区·胜者为王”载具刷新信息：A/B 点共用同一刷新位置。
    // 仅替换刷新点和规则，保留该地图其他已有编辑。
    if (sourceVersion < 14) {
      const official = winnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const current = winner.maps.ember ?? modeMapFromOfficial('ember', official)
      const builtin = modeMapFromOfficial('ember', official)
      winner.maps.ember = {
        ...current,
        vehicleRefreshPoints: builtin.vehicleRefreshPoints,
        vehicleRefreshRules: builtin.vehicleRefreshRules,
        updatedAt: Date.now(),
      }
    }
    // v15 修正“断层·胜者为王” S2 守方活动区的重复边界。
    // 只替换对应的阶段区域，不覆盖该地图的其他编辑内容。
    if (sourceVersion < 15) {
      const official = winnerTakesAllOfficial.maps.fault as unknown as OfficialModeMapData
      const current = winner.maps.fault ?? modeMapFromOfficial('fault', official)
      const builtin = modeMapFromOfficial('fault', official)
      const correctedZone = builtin.zones.find((zone) => zone.stageId === 'S2' && zone.role === 'defense-base')
      if (correctedZone) {
        const hasZone = current.zones.some((zone) => zone.stageId === 'S2' && zone.role === 'defense-base')
        winner.maps.fault = {
          ...current,
          zones: hasZone
            ? current.zones.map((zone) => zone.stageId === 'S2' && zone.role === 'defense-base' ? correctedZone : zone)
            : [...current.zones, correctedZone],
          updatedAt: Date.now(),
        }
      }
    }
    // v16 固化 2026-08-17“堑壕战·胜者为王”官方区域数据。
    if (sourceVersion < 16) {
      const official = winnerTakesAllOfficial.maps.trench as unknown as OfficialModeMapData
      winner.maps.trench = modeMapFromOfficial('trench', official)
    }
    // v17 固化 2026-08-17“断轨·胜者为王”官方数据。
    if (sourceVersion < 17) {
      const official = winnerTakesAllOfficial.maps.brokentrack as unknown as OfficialModeMapData
      winner.maps.brokentrack = modeMapFromOfficial('brokentrack', official)
    }
    // v19 固化 2026-08-21 导出的全部 11 张“胜者为王”地图数据。
    // 本轮是全量正式数据发布，统一替换旧内置地图，避免局部迁移遗留旧阶段、
    // 区域、复活点、道具、部署或载具刷新规则。
    if (sourceVersion < 19) {
      for (const map of MAPS) {
        const official = (winnerTakesAllOfficial.maps as unknown as Partial<Record<string, OfficialModeMapData>>)[map.id]
        if (!official) continue
        winner.maps[map.id] = modeMapFromOfficial(map.id, official)
      }
    }
    // v22 将胜者为王旧的数组序号型复活点 UID 迁移为固化稳定 UID。
    // 只替换内置复活点身份并补齐官方部署载具；用户改名、移动及自建元素均保留。
    if (sourceVersion < 22) {
      for (const map of MAPS) {
        const official = (winnerTakesAllOfficial.maps as unknown as Partial<Record<string, OfficialModeMapData>>)[map.id]
        if (!official) continue
        const builtin = modeMapFromOfficial(map.id, official)
        const current = winner.maps[map.id]
        if (!current) {
          winner.maps[map.id] = builtin
          continue
        }
        const usedBuiltin = new Set<string>()
        const migrated = current.spawns.map((spawn) => {
          const sameSideStage = builtin.spawns.filter((candidate) => candidate.stageId === spawn.stageId && candidate.side === spawn.side)
          const coordinateMatch = sameSideStage.find((candidate) => Math.abs(candidate.lat - spawn.lat) < 0.001 && Math.abs(candidate.lng - spawn.lng) < 0.001)
          const legacyIndex = spawn.uid.match(/(?:attack|defense)-spawn-(\d+)$/)?.[1]
          const indexMatch = legacyIndex == null ? undefined : sameSideStage[Number(legacyIndex)]
          const source = builtin.spawns.find((candidate) => candidate.uid === spawn.uid) ?? coordinateMatch ?? indexMatch
          if (!source) return spawn
          usedBuiltin.add(source.uid)
          const vehicleKeys = new Set(spawn.deployVehicles.map((vehicle) => `${vehicle.name}:${vehicle.icon}`))
          const missingVehicles = source.deployVehicles.filter((vehicle) => !vehicleKeys.has(`${vehicle.name}:${vehicle.icon}`))
          const deployVehicles = [...spawn.deployVehicles, ...missingVehicles.map((vehicle) => ({ ...vehicle }))]
          return {
            ...spawn,
            uid: source.uid,
            vehicleDeploy: spawn.vehicleDeploy || deployVehicles.length > 0,
            vehicleCategories: [...new Set(deployVehicles.map((vehicle) => vehicle.category))],
            deployVehicles,
          }
        })
        const added = builtin.spawns.filter((spawn) => !usedBuiltin.has(spawn.uid))
        winner.maps[map.id] = {
          ...current,
          spawns: [...migrated, ...added.map((spawn) => ({ ...spawn, deployVehicles: spawn.deployVehicles.map((vehicle) => ({ ...vehicle })) }))],
          updatedAt: Date.now(),
        }
      }
    }
    // v23 固化 2026-08-23“攀升·胜者为王”新增的 8 个冲锋舟刷新点与规则。
    // 按稳定 UID 更新官方条目并追加缺失条目，同时保留用户自建的其他刷新数据。
    if (sourceVersion < 23) {
      const official = winnerTakesAllOfficial.maps.ascent as unknown as OfficialModeMapData
      const current = winner.maps.ascent ?? modeMapFromOfficial('ascent', official)
      const builtin = modeMapFromOfficial('ascent', official)
      const refreshPoints = new Map(current.vehicleRefreshPoints.map((point) => [point.uid, point]))
      const refreshRules = new Map(current.vehicleRefreshRules.map((rule) => [rule.uid, rule]))
      builtin.vehicleRefreshPoints.forEach((point) => refreshPoints.set(point.uid, point))
      builtin.vehicleRefreshRules.forEach((rule) => refreshRules.set(rule.uid, rule))
      winner.maps.ascent = {
        ...current,
        vehicleRefreshPoints: [...refreshPoints.values()],
        vehicleRefreshRules: [...refreshRules.values()],
        updatedAt: Date.now(),
      }
    }
    // v24 固化 2026-08-23“堑壕战·胜者为王”A 点占领区及 S1-S3 活动区范围。
    // 仅按稳定 UID 替换本次变更的官方区域，保留其他地图元素和用户自建区域。
    if (sourceVersion < 24) {
      const official = winnerTakesAllOfficial.maps.trench as unknown as OfficialModeMapData
      const current = winner.maps.trench ?? modeMapFromOfficial('trench', official)
      const builtin = modeMapFromOfficial('trench', official)
      const updatedZoneUids = new Set([
        'builtin_wta_trench_S1_front',
        'builtin_wta_trench_S1_attack-base',
        'builtin_wta_trench_S1_defense-base',
        'builtin_wta_trench_S1_capture-0',
        'builtin_wta_trench_S2_front',
        'builtin_wta_trench_S2_attack-base',
        'builtin_wta_trench_S2_defense-base',
        'builtin_wta_trench_S3_front',
        'builtin_wta_trench_S3_attack-base',
      ])
      const replacements = new Map(
        builtin.zones
          .filter((zone) => updatedZoneUids.has(zone.uid))
          .map((zone) => [zone.uid, zone]),
      )
      const zones = current.zones.map((zone) => replacements.get(zone.uid) ?? zone)
      const existingZoneUids = new Set(zones.map((zone) => zone.uid))
      replacements.forEach((zone, uid) => {
        if (!existingZoneUids.has(uid)) zones.push(zone)
      })
      winner.maps.trench = {
        ...current,
        zones,
        updatedAt: Date.now(),
      }
    }
    // v25 固化 2026-08-23“堑壕战·胜者为王”S4、S5 进攻方活动区。
    // 其余数据与上一版语义一致，仅替换本次变化的两个官方区域。
    if (sourceVersion < 25) {
      const official = winnerTakesAllOfficial.maps.trench as unknown as OfficialModeMapData
      const current = winner.maps.trench ?? modeMapFromOfficial('trench', official)
      const builtin = modeMapFromOfficial('trench', official)
      const updatedZoneUids = new Set([
        'builtin_wta_trench_S4_attack-base',
        'builtin_wta_trench_S5_attack-base',
      ])
      const replacements = new Map(
        builtin.zones
          .filter((zone) => updatedZoneUids.has(zone.uid))
          .map((zone) => [zone.uid, zone]),
      )
      const zones = current.zones.map((zone) => replacements.get(zone.uid) ?? zone)
      const existingZoneUids = new Set(zones.map((zone) => zone.uid))
      replacements.forEach((zone, uid) => {
        if (!existingZoneUids.has(uid)) zones.push(zone)
      })
      winner.maps.trench = {
        ...current,
        zones,
        updatedAt: Date.now(),
      }
    }
    // v26 固化 2026-08-27“烬区 / 堑壕战·胜者为王·PC端”完整单图数据。
    if (sourceVersion < 26) {
      for (const mapId of ['ember', 'trench'] as const) {
        const official = winnerTakesAllOfficial.maps[mapId] as unknown as OfficialModeMapData
        winner.maps[mapId] = modeMapFromOfficial(mapId, official)
      }
    }
    // v27 将胜者为王从单份 maps 深复制为 PC / PE 两套完全独立的数据。
    // 初次迁移两端内容相同；后续编辑、导入与固化均只改变所选数据端。
    if (sourceVersion < 27 || !winner.platformMaps?.pc || !winner.platformMaps?.mobile) {
      const pcSource = winner.platformMaps?.pc ?? winner.maps
      const mobileSource = winner.platformMaps?.mobile ?? pcSource
      const pcMaps = structuredClone(pcSource)
      const mobileMaps = structuredClone(mobileSource)
      winner.platformMaps = { ...winner.platformMaps, pc: pcMaps, mobile: mobileMaps }
      winner.maps = pcMaps
      winner.updatedAt = Date.now()
    } else {
      // maps 始终保持为 PC 兼容别名，避免旧调用误读 PE 数据。
      winner.maps = winner.platformMaps.pc
    }
    // v28 固化 2026-08-27“烬区·胜者为王·PE端”更新。
    // 只替换移动端烬区，PC 数据端以及移动端其他地图保持不变。
    if (sourceVersion < 28) {
      const official = mobileWinnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const mobileMaps = winner.platformMaps?.mobile ?? structuredClone(winner.maps)
      mobileMaps.ember = modeMapFromOfficial('ember', official)
      winner.platformMaps = { ...winner.platformMaps, mobile: mobileMaps }
      winner.maps = winner.platformMaps.pc ?? winner.maps
      winner.updatedAt = Date.now()
    }
    // v29 仅更新“烬区·胜者为王·PE端”的 A 点刷新载具规则，
    // 保留用户在该地图上的其他编辑内容。
    if (sourceVersion < 29) {
      const official = mobileWinnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const builtin = modeMapFromOfficial('ember', official)
      const mobileMaps = winner.platformMaps?.mobile ?? structuredClone(winner.maps)
      const current = mobileMaps.ember ?? builtin
      mobileMaps.ember = {
        ...current,
        vehicleRefreshRules: builtin.vehicleRefreshRules,
        updatedAt: Date.now(),
      }
      winner.platformMaps = { ...winner.platformMaps, mobile: mobileMaps }
      winner.maps = winner.platformMaps.pc ?? winner.maps
      winner.updatedAt = Date.now()
    }
    // v32 固化 2026-08-27“烬区·胜者为王·PE端”独立官方数据。
    // 完整替换该单图，包括胜者模式专属的载具刷新点与刷新规则。
    if (sourceVersion < 32) {
      const official = mobileWinnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const mobileMaps = winner.platformMaps?.mobile ?? structuredClone(winner.maps)
      mobileMaps.ember = modeMapFromOfficial('ember', official)
      winner.platformMaps = { ...winner.platformMaps, mobile: mobileMaps }
      winner.maps = winner.platformMaps.pc ?? winner.maps
      winner.updatedAt = Date.now()
    }
    // v33 固化 2026-08-27“烬区·胜者为王·PC端”完整官方数据。
    // 只替换 PC 端烬区；移动端和其他地图继续保留各自独立数据。
    if (sourceVersion < 33) {
      const official = winnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const pcMaps = winner.platformMaps?.pc ?? winner.maps
      pcMaps.ember = modeMapFromOfficial('ember', official)
      winner.platformMaps = { ...winner.platformMaps, pc: pcMaps }
      winner.maps = pcMaps
      winner.updatedAt = Date.now()
    }
    // v34 固化 2026-08-27“烬区·胜者为王·PE端”完整官方数据。
    // 只替换移动端烬区；PC 端和其他地图继续保留各自独立数据。
    if (sourceVersion < 34) {
      const official = mobileWinnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const mobileMaps = winner.platformMaps?.mobile ?? structuredClone(winner.maps)
      mobileMaps.ember = modeMapFromOfficial('ember', official)
      winner.platformMaps = { ...winner.platformMaps, mobile: mobileMaps }
      winner.maps = winner.platformMaps.pc ?? winner.maps
      winner.updatedAt = Date.now()
    }
    // v35 新增腾讯官方“摩格旧城区”底图与双端攻防数据。
    // 老用户保留已有地图编辑，只补入此前不存在的新地图；官方尚未发布该图的
    // 胜者为王数据，因此胜者档案暂以攻防底稿初始化，供模式配置器继续编辑。
    if (sourceVersion < 35) {
      for (const gameDataPlatform of ['pc', 'mobile'] as const) {
        const attackMaps: Record<string, ModeMapOverride> = attackDefense.platformMaps?.[gameDataPlatform] ?? {}
        const attackBuiltin = syncModeMapFromAttackDefense(
          'mogoldtown',
          stagesForPlatform(gameDataPlatform).mogoldtown ?? [],
          propsForPlatform(gameDataPlatform),
          deployForPlatform(gameDataPlatform),
        )
        if (!attackMaps.mogoldtown) attackMaps.mogoldtown = attackBuiltin
        attackDefense.platformMaps = { ...attackDefense.platformMaps, [gameDataPlatform]: attackMaps }

        const winnerMaps: Record<string, ModeMapOverride> = winner.platformMaps?.[gameDataPlatform] ?? {}
        if (!winnerMaps.mogoldtown) winnerMaps.mogoldtown = structuredClone(attackBuiltin)
        winner.platformMaps = { ...winner.platformMaps, [gameDataPlatform]: winnerMaps }
      }
      attackDefense.maps = attackDefense.platformMaps?.pc ?? attackDefense.maps
      winner.maps = winner.platformMaps?.pc ?? winner.maps
      attackDefense.updatedAt = Date.now()
      winner.updatedAt = Date.now()
    }
  }
  // v36 修正摩格旧城区胜者底稿：每个数据端从对应攻防配置一次性深复制。
  // 即使 v35 已创建过空白或错误底稿，也重新初始化；后续编辑不再相互联动。
  if (sourceVersion < 36) {
    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    if (winner) {
      for (const gameDataPlatform of ['pc', 'mobile'] as const) {
        const source = attackDefense.platformMaps?.[gameDataPlatform]?.mogoldtown
          ?? syncModeMapFromAttackDefense('mogoldtown', stagesForPlatform(gameDataPlatform).mogoldtown ?? [], propsForPlatform(gameDataPlatform), deployForPlatform(gameDataPlatform))
        winner.platformMaps = {
          ...winner.platformMaps,
          [gameDataPlatform]: {
            ...winner.platformMaps?.[gameDataPlatform],
            mogoldtown: structuredClone(source),
          },
        }
      }
      winner.maps = winner.platformMaps!.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v37 修复已确认的“烬区·移动端·C2”跨阶段关联。
  // 旧版规范化在坐标为空时按重复名称回退，曾把 S4 C2 绑定到 S3 C2；
  // 这里只处理稳定的内置 UID，用户自定义据点/区域和其他地图不参与迁移。
  if (sourceVersion < 37) {
    const repairKnownObjective = (
      map: ModeMapOverride | undefined,
      builtin: ModeMapOverride,
      objectiveUid: string,
      expectedName: string,
    ): boolean => {
      if (!map) return false
      const point = map.objectives.find((item) => item.uid === objectiveUid && item.name === expectedName)
      const builtinPoint = builtin.objectives.find((item) => item.uid === objectiveUid && item.name === expectedName)
      if (!point || !builtinPoint || point.stageId !== builtinPoint.stageId) return false
      const related = point.captureZoneUid ? map.zones.find((zone) => zone.uid === point.captureZoneUid) : undefined
      const relationIsValid = Boolean(related && related.stageId === point.stageId)
      if (relationIsValid) return false

      const builtinZone = builtinPoint.captureZoneUid
        ? builtin.zones.find((zone) => zone.uid === builtinPoint.captureZoneUid && zone.stageId === builtinPoint.stageId)
        : undefined
      if (builtinZone && !map.zones.some((zone) => zone.uid === builtinZone.uid)) {
        map.zones = [...map.zones, structuredClone(builtinZone)]
      }
      point.captureZoneUid = builtinPoint.captureZoneUid
      if (builtinPoint.captureZoneUid) {
        map.zones = map.zones.map((zone) => zone.uid === builtinPoint.captureZoneUid
          ? { ...zone, stageId: point.stageId, role: 'capture', objectiveUid: point.uid }
          : zone)
      }
      map.updatedAt = Date.now()
      return true
    }

    const mobileAttackMaps = attackDefense.platformMaps?.mobile
    const attackBuiltin = syncModeMapFromAttackDefense(
      'ember',
      stagesForPlatform('mobile').ember ?? [],
      propsForPlatform('mobile'),
      deployForPlatform('mobile'),
    )
    repairKnownObjective(mobileAttackMaps?.ember, attackBuiltin, 'sync_ember_S4_objective-0', '据点C2')

    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    const mobileWinnerMap = winner?.platformMaps?.mobile?.ember
    if (mobileWinnerMap) {
      const official = mobileWinnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData
      const winnerBuiltin = modeMapFromOfficial('ember', official)
      repairKnownObjective(mobileWinnerMap, winnerBuiltin, 'builtin_wta_ember_S3_objective-1', '据点C2')
      repairKnownObjective(mobileWinnerMap, winnerBuiltin, 'builtin_wta_ember_S4_objective-0', '据点C2')
      if (winner.platformMaps) winner.maps = winner.platformMaps.pc ?? winner.maps
    }
  }
  // v38 固化 2026-09-12“乌姆斯运河·胜者为王”双端 S3 部署载具修订：
  // PC / PE 攻守双方 F-45A 均由 2 架调整为 1 架；PC 同步统一轮式突击炮正式名称。
  // 只更新两个内置复活点上的对应官方载具，不影响用户自建载具。
  if (sourceVersion < 38) {
    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    const targetSpawnUids = new Set([
      'spawn_wta_pc_umuscanal_s3_attack_1hybvjm',
      'spawn_wta_pc_umuscanal_s3_defense_vt5k4t',
    ])
    for (const gameDataPlatform of ['pc', 'mobile'] as const) {
      const map = winner?.platformMaps?.[gameDataPlatform]?.umuscanal
      if (!map) continue
      map.spawns = map.spawns.map((spawn) => {
        if (!targetSpawnUids.has(spawn.uid)) return spawn
        return {
          ...spawn,
          deployVehicles: spawn.deployVehicles.map((vehicle) => {
            if (vehicle.icon === 'f45azdj') return { ...vehicle, num: 1 }
            if (gameDataPlatform === 'pc' && spawn.uid === 'spawn_wta_pc_umuscanal_s3_defense_vt5k4t' && vehicle.icon === 'lstjp') {
              return { ...vehicle, name: 'FSV轮式突击炮' }
            }
            return vehicle
          }),
        }
      })
      map.updatedAt = Date.now()
    }
    if (winner?.platformMaps) winner.maps = winner.platformMaps.pc ?? winner.maps
    if (winner) winner.updatedAt = Date.now()
  }
  // v39 固化摩格旧城区 PC 胜者配置；手游数据保持独立。
  if (sourceVersion < 39) {
    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    if (winner) {
      const map = modeMapFromOfficial('mogoldtown', winnerTakesAllOfficial.maps.mogoldtown as unknown as OfficialModeMapData)
      winner.platformMaps = { ...winner.platformMaps, pc: { ...winner.platformMaps?.pc, mogoldtown: map } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v40 将摩格旧城区修订同步到双端攻防和胜者，分别创建独立配置。
  if (sourceVersion < 40) {
    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    for (const gameDataPlatform of ['pc', 'mobile'] as const) {
      const attackMap = syncModeMapFromAttackDefense('mogoldtown', stagesForPlatform(gameDataPlatform).mogoldtown ?? [], propsForPlatform(gameDataPlatform), deployForPlatform(gameDataPlatform))
      attackDefense.platformMaps = { ...attackDefense.platformMaps, [gameDataPlatform]: { ...attackDefense.platformMaps?.[gameDataPlatform], mogoldtown: attackMap } }
      if (winner) {
        const official = gameDataPlatform === 'pc' ? winnerTakesAllOfficial.maps.mogoldtown : mobileWinnerTakesAllOfficial.maps.mogoldtown
        const winnerMap = modeMapFromOfficial('mogoldtown', official as unknown as OfficialModeMapData)
        winner.platformMaps = { ...winner.platformMaps, [gameDataPlatform]: { ...winner.platformMaps?.[gameDataPlatform], mogoldtown: winnerMap } }
      }
    }
    attackDefense.maps = attackDefense.platformMaps!.pc!
    attackDefense.updatedAt = Date.now()
    if (winner) {
      winner.maps = winner.platformMaps!.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v41 新增官方天际港双端攻防，胜者分别从同端攻防深复制初始化。
  // 仅补入缺失的新地图，保留既有地图与已导入/编辑的天际港配置。
  if (sourceVersion < 41) {
    const winner = profiles.find((profile) => profile.id === 'winner-takes-all')
    let addedAttack = false
    let addedWinner = false
    for (const gameDataPlatform of ['pc', 'mobile'] as const) {
      const attackMaps: Record<string, ModeMapOverride> = { ...attackDefense.platformMaps?.[gameDataPlatform] }
      if (!attackMaps.skyport) {
        attackMaps.skyport = syncModeMapFromAttackDefense(
          'skyport', stagesForPlatform(gameDataPlatform).skyport ?? [],
          propsForPlatform(gameDataPlatform), deployForPlatform(gameDataPlatform),
        )
        addedAttack = true
      }
      attackDefense.platformMaps = { ...attackDefense.platformMaps, [gameDataPlatform]: attackMaps }
      if (winner) {
        const winnerMaps: Record<string, ModeMapOverride> = { ...winner.platformMaps?.[gameDataPlatform] }
        if (!winnerMaps.skyport) {
          winnerMaps.skyport = gameDataPlatform === 'pc'
            ? skyportCommanderDraft(attackMaps.skyport) : winnerDraftFromAttackDefense(attackMaps.skyport)
          addedWinner = true
        }
        winner.platformMaps = { ...winner.platformMaps, [gameDataPlatform]: winnerMaps }
      }
    }
    attackDefense.maps = attackDefense.platformMaps!.pc!
    if (addedAttack) attackDefense.updatedAt = Date.now()
    if (winner?.platformMaps) winner.maps = winner.platformMaps.pc ?? winner.maps
    if (winner && addedWinner) winner.updatedAt = Date.now()
  }
  // v42 同步烬区新提取的 S1–S3 据点活动区、攻守活动区与占领区。
  // 只更新两种内置模式的四套区域；S4、复活点、载具、用户区域及其他地图独立保留。
  if (sourceVersion < 42) {
    for (const profile of profiles.filter((item) => item.id === 'attack-defense' || item.id === 'winner-takes-all')) {
      let changed = false
      for (const platform of ['pc', 'mobile'] as const) {
        const maps = profile.platformMaps?.[platform] ?? {}
        const builtin = profile.id === 'attack-defense'
          ? syncModeMapFromAttackDefense('ember', stagesForPlatform(platform).ember ?? [], propsForPlatform(platform), deployForPlatform(platform))
          : modeMapFromOfficial('ember', (platform === 'pc' ? winnerTakesAllOfficial : mobileWinnerTakesAllOfficial).maps.ember as unknown as OfficialModeMapData, true)
        const current = maps.ember
        const synced = current ? syncEmberClientRegionZones(current, builtin) : builtin
        if (synced === current) continue
        profile.platformMaps = { ...profile.platformMaps, [platform]: { ...maps, ember: synced } }
        changed = true
      }
      if (profile.platformMaps?.pc) profile.maps = profile.platformMaps.pc
      if (changed) profile.updatedAt = Date.now()
    }
  }
  // v43/v44：保留 S4 两个攻方点，其余由 S3 独立复制，并排除已炸毁的 C1 据点/占领区。
  if (sourceVersion < 44) {
    for (const profile of profiles.filter((item) => item.id === 'attack-defense' || item.id === 'winner-takes-all')) {
      let changed = false
      for (const platform of ['pc', 'mobile'] as const) {
        const maps = profile.platformMaps?.[platform]
        const current = maps?.ember
        if (!current) continue
        const builtin = profile.id === 'attack-defense'
          ? syncModeMapFromAttackDefense('ember', stagesForPlatform(platform).ember ?? [], propsForPlatform(platform), deployForPlatform(platform))
          : modeMapFromOfficial('ember', (platform === 'pc' ? winnerTakesAllOfficial : mobileWinnerTakesAllOfficial).maps.ember as unknown as OfficialModeMapData, true)
        const synced = withEmberStageFourMap(current, builtin.spawns)
        if (synced === current) continue
        profile.platformMaps = { ...profile.platformMaps, [platform]: { ...maps, ember: synced } }
        changed = true
      }
      if (profile.platformMaps?.pc) profile.maps = profile.platformMaps.pc
      if (changed) profile.updatedAt = Date.now()
    }
  }
  // v45：仅为 PC 胜者烬区补齐已核实的客户端生成表信息。
  // 不覆盖冷却、坐标、用户自定义规则/载具，也不影响手游或攻防数据。
  if (sourceVersion < 45 && winner) {
    const pcMaps = winner.platformMaps?.pc
    const current = pcMaps?.ember
    if (current) {
      const builtin = modeMapFromOfficial('ember', winnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData)
      const synced = syncEmberPcWinnerSpawnerInfo(current, builtin)
      if (synced !== current) {
        winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ember: synced } }
        winner.maps = winner.platformMaps.pc!
        winner.updatedAt = Date.now()
      }
    }
  }
  // v46 将 PC 胜者烬区的 S1 据点活动区迁移到已核实的 35 点 PC 轮廓。
  if (sourceVersion < 46 && winner?.platformMaps?.pc?.ember) {
    const pcMaps = winner.platformMaps.pc
    const current = pcMaps.ember
    const updated = withEmberPcWinnerS1Region(current)
    if (updated !== current) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ember: updated } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v47 同步 PC 胜者堑壕战的区域、据点中心和生成位置，并重绑轮突独立刷新点。
  if (sourceVersion < 47 && winner?.platformMaps?.pc?.trench) {
    const pcMaps = winner.platformMaps.pc
    const current = pcMaps.trench
    const builtin = modeMapFromOfficial('trench', winnerTakesAllOfficial.maps.trench as unknown as OfficialModeMapData)
    const updated = withTrenchPcWinnerData(current, builtin)
    if (updated !== current) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, trench: updated } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v48 将补丁 565 的天际港位置与设施写入已有 PC 存档；指挥官不套用普通攻防载具规则。
  if (sourceVersion < 48) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps?.skyport) continue
      const updated = withSkyportPcHotfix(pcMaps.skyport, modeId)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v49 补齐胜者自身表可核实的条目与共享生成器替换，不重置 v48 后的位置编辑。
  if (sourceVersion < 49 && winner?.platformMaps?.pc?.skyport) {
    const pcMaps = winner.platformMaps.pc
    const updated = withSkyportPcCommanderRules(pcMaps.skyport)
    if (updated !== pcMaps.skyport) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, skyport: updated } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v50 仅补入大事件后阶段，不重置已有 PC 阶段或移动端内容。
  if (sourceVersion < 50) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps?.skyport) continue
      const updated = withSkyportPcStageFour(pcMaps.skyport, modeId)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v51 按用户要求为既有 S2 FSV 沿用 ORV 的 80% 条件，保留位置及其他编辑。
  if (sourceVersion < 51) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps?.skyport) continue
      const updated = withSkyportPcS2FsvCondition(pcMaps.skyport, modeId)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v52 移除 S2 FSV 刷新卡片的自动备注，保留条件及用户自行补充的文字。
  if (sourceVersion < 52) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps?.skyport) continue
      const updated = withoutSkyportPcS2FsvNote(pcMaps.skyport, modeId)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v53：只修订攀升 PC 胜者 S1 海上基地的武直，不重建复活点或其他载具。
  // 默认旧 CD 150 -> 指挥官模板 100；已手动填写的其他 CD/次数继续保留。
  if (sourceVersion < 53 && winner?.platformMaps?.pc?.ascent) {
    const map = winner.platformMaps.pc.ascent
    let changed = false
    const spawns = map.spawns.map((spawn) => {
      if (spawn.uid !== 'spawn_wta_pc_ascent_s1_attack_57mcir' || spawn.stageId !== 'S1' || spawn.side !== 'attack') return spawn
      const deployVehicles = spawn.deployVehicles.map((vehicle) => {
        if (vehicle.icon !== 'tjzsj') return vehicle
        const cd = vehicle.cd === 150 ? 100 : vehicle.cd
        const deployCount = normalizeDeploymentCount(vehicle.deployCount) === 1 ? 2 : vehicle.deployCount
        if (cd === vehicle.cd && deployCount === vehicle.deployCount) return vehicle
        changed = true
        return { ...vehicle, cd, deployCount }
      })
      return { ...spawn, deployVehicles }
    })
    if (changed) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...winner.platformMaps.pc, ascent: { ...map, spawns, updatedAt: Date.now() } } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v54 只为现有天际港滑索补充三维端点配对信息，不重建或移动用户节点。
  if (sourceVersion < 54) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps?.skyport) continue
      const updated = withSkyportPcZiplineMetadata(pcMaps.skyport)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v55：只更新 PC 攀升/风暴眼的空中补给站；之后编辑或删除不再自动重置。
  if (sourceVersion < 55) {
    for (const profile of profiles.filter((p) => p.id === 'attack-defense' || p.id === 'winner-takes-all')) {
      const pcMaps = profile.platformMaps?.pc
      if (!pcMaps) continue
      let updatedMaps = pcMaps
      for (const mapId of ['ascent', 'stormeye']) {
        const current = pcMaps[mapId]
        if (!current) continue
        const updated = withPcAirSupplyStations(current)
        if (updated !== current) updatedMaps = { ...updatedMaps, [mapId]: updated }
      }
      if (updatedMaps === pcMaps) continue
      profile.platformMaps = { ...profile.platformMaps, pc: updatedMaps }
      profile.maps = updatedMaps
      profile.updatedAt = Date.now()
    }
  }
  // v56 补齐攀升滑索双端，并修正天际港未编辑端点遗漏的蓝图继承变换。
  if (sourceVersion < 56) {
    for (const modeId of ['attack-defense', 'winner-takes-all'] as const) {
      const profile = profiles.find((item) => item.id === modeId)
      const pcMaps = profile?.platformMaps?.pc
      if (!profile || !pcMaps) continue
      const next = { ...pcMaps }
      if (next.skyport) next.skyport = withSkyportPcZiplineMetadata(next.skyport, true)
      if (next.ascent) next.ascent = withAscentPcZiplines(next.ascent, modeId)
      if (next.skyport === pcMaps.skyport && next.ascent === pcMaps.ascent) continue
      profile.platformMaps = { ...profile.platformMaps, pc: next }
      profile.maps = next
      profile.updatedAt = Date.now()
    }
  }
  // v57：补上天际港两处 PC 空中补给站，不重置设施/阶段或滑索编辑。
  if (sourceVersion < 57) {
    for (const profile of profiles.filter((p) => p.id === 'attack-defense' || p.id === 'winner-takes-all')) {
      const pcMaps = profile.platformMaps?.pc
      if (!pcMaps?.skyport) continue
      const updated = withPcAirSupplyStations(pcMaps.skyport)
      if (updated === pcMaps.skyport) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, skyport: updated } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v58: PC攀升共用关卡的区域/道具和S4尖塔坍塌后的备用区域。
  // 仅执行一次，之后编辑器的修改不会再被资源快照动态覆盖。
  if (sourceVersion < 58) {
    for (const profile of profiles.filter((p) => p.id === 'attack-defense' || p.id === 'winner-takes-all')) {
      const pcMaps = profile.platformMaps?.pc
      if (!pcMaps?.ascent) continue
      const ascent = withAscentPcData(pcMaps.ascent)
      if (ascent === pcMaps.ascent) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, ascent } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v59：补齐烬区 PC 胜者的四个载具生成位，保留复活点和用户已有部署坐标。
  if (sourceVersion < 59 && winner?.platformMaps?.pc?.ember) {
    const pcMaps = winner.platformMaps.pc
    const builtin = modeMapFromOfficial('ember', winnerTakesAllOfficial.maps.ember as unknown as OfficialModeMapData)
    const ember = syncEmberPcVehicleDeployPositions(pcMaps.ember, builtin)
    if (ember !== pcMaps.ember) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ember } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v60：只补齐 PC 胜者攀升已核对的载具生成位，不移动复活点。
  if (sourceVersion < 60 && winner?.platformMaps?.pc?.ascent) {
    const pcMaps = winner.platformMaps.pc
    const builtin = modeMapFromOfficial('ascent', winnerTakesAllOfficial.maps.ascent as unknown as OfficialModeMapData)
    const ascent = syncAscentPcVehicleDeployPositions(pcMaps.ascent, builtin)
    if (ascent !== pcMaps.ascent) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ascent } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v61：只修正两处LD3000图标，并移除误标的基地自动设施；保留已有区域与位置编辑。
  if (sourceVersion < 61) {
    for (const profile of profiles.filter((p) => p.id === 'attack-defense' || p.id === 'winner-takes-all')) {
      const pcMaps = profile.platformMaps?.pc
      if (!pcMaps?.ascent) continue
      const ascent = withAscentPcWeaponCorrections(pcMaps.ascent)
      if (ascent === pcMaps.ascent) continue
      profile.platformMaps = { ...profile.platformMaps, pc: { ...pcMaps, ascent } }
      profile.maps = profile.platformMaps.pc!
      profile.updatedAt = Date.now()
    }
  }
  // v62：PC 胜者攀升的条件刷新与开局引导船坐标，补上 S4 的 100 兵力 ORV。
  if (sourceVersion < 62 && winner?.platformMaps?.pc?.ascent) {
    const pcMaps = winner.platformMaps.pc
    const ascent = withAscentPcRefreshCoordinates(pcMaps.ascent)
    if (ascent !== pcMaps.ascent) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ascent } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v63：临界点仅同步PC胜者；不把Camp空条件或未对应ID猜成地图刷新规则。
  if (sourceVersion < 63 && winner?.platformMaps?.pc?.flashpoint) {
    const pcMaps = winner.platformMaps.pc
    const flashpoint = withFlashpointPcWinnerData(pcMaps.flashpoint)
    if (flashpoint !== pcMaps.flashpoint) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, flashpoint } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v64：撤回临界点 v63 批量覆盖/隐藏CD的回归；不重建地图，不触碰刷新规则。
  if (sourceVersion < 64 && winner?.platformMaps?.pc?.flashpoint) {
    const pcMaps = winner.platformMaps.pc
    const flashpoint = repairFlashpointPcWinnerCooldowns(pcMaps.flashpoint)
    if (flashpoint !== pcMaps.flashpoint) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, flashpoint } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v65：风暴眼仅同步PC胜者；条件按原生阶段键去重，不影响其他模式/数据端。
  if (sourceVersion < 65 && winner?.platformMaps?.pc?.stormeye) {
    const pcMaps = winner.platformMaps.pc
    const stormeye = withStormeyePcWinnerData(pcMaps.stormeye)
    if (stormeye !== pcMaps.stormeye) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, stormeye } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v66：攀升PC胜者部署全面采用MapID601资源，未绑定条目保留来源，不构造入口。
  if (sourceVersion < 66 && winner?.platformMaps?.pc?.ascent) {
    const pcMaps = winner.platformMaps.pc
    const ascent = withAscentPcWinnerDeployment(pcMaps.ascent)
    winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ascent } }
    winner.maps = winner.platformMaps.pc!
    winner.updatedAt = Date.now()
  }
  // v67: only PC ordinary attack/defense Ascent uses MapID54. Never migrate commander/mobile.
  if (sourceVersion < 67 && attackDefense?.platformMaps?.pc?.ascent) {
    const pcMaps = attackDefense.platformMaps.pc
    const ascent = withAscentPcAttackDefense(pcMaps.ascent, attackDefense.id, 'pc')
    if (ascent !== pcMaps.ascent) {
      attackDefense.platformMaps = { ...attackDefense.platformMaps, pc: { ...pcMaps, ascent } }
      attackDefense.maps = attackDefense.platformMaps.pc!
      attackDefense.updatedAt = Date.now()
    }
  }
  // v68: only PC ordinary AD uses MapIDs 75/33/302/107; preserve edits, commander and mobile.
  if (sourceVersion < 68 && attackDefense?.platformMaps?.pc) {
    const pcMaps = { ...attackDefense.platformMaps.pc }
    let changed = false
    for (const id of PC_ORDINARY_ATTACK_DEFENSE_MAP_IDS) {
      if (!pcMaps[id]) continue
      const updated = withPcOrdinaryAttackDefense(pcMaps[id], attackDefense.id, 'pc')
      if (updated === pcMaps[id]) continue
      pcMaps[id] = updated
      changed = true
    }
    if (changed) {
      attackDefense.platformMaps = { ...attackDefense.platformMaps, pc: pcMaps }
      attackDefense.maps = pcMaps
      attackDefense.updatedAt = Date.now()
    }
  }
  // v69: PC Ember commander MapID602 only; ordinary AD/mobile never use these templates or positions.
  if (sourceVersion < 69 && winner?.platformMaps?.pc?.ember) {
    const pcMaps = winner.platformMaps.pc
    const ember = withEmberPcCommanderData(pcMaps.ember, winner.id, 'pc')
    if (ember !== pcMaps.ember) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ember } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v70: only already-linked PC winner Flashpoint vehicle quotas; no geometry/CD/mobile changes.
  if (sourceVersion < 70 && winner?.platformMaps?.pc?.flashpoint) {
    const pcMaps = winner.platformMaps.pc
    const flashpoint = withFlashpointPcWinnerDeploymentLimits(pcMaps.flashpoint)
    if (flashpoint !== pcMaps.flashpoint) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, flashpoint } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v71: restore only ammo markers dropped by v69; older user deletions remain respected.
  if (sourceVersion >= 69 && sourceVersion < 71 && winner?.platformMaps?.pc?.ember) {
    const pcMaps = winner.platformMaps.pc
    const ember = withEmberPcCommanderRetainedProps(pcMaps.ember, winner.id, 'pc')
    if (ember !== pcMaps.ember) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, ember } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v72: complete PC winner Trench MapID605 baseline only; preserve other modes/platforms.
  if (sourceVersion < 72 && winner?.platformMaps?.pc?.trench) {
    const pcMaps = winner.platformMaps.pc
    const trench = withTrenchPcCommanderData(pcMaps.trench, winner.id, 'pc')
    if (trench !== pcMaps.trench) {
      winner.platformMaps = { ...winner.platformMaps, pc: { ...pcMaps, trench } }
      winner.maps = winner.platformMaps.pc!
      winner.updatedAt = Date.now()
    }
  }
  // v73: PC ordinary Skyport independently follows MapID165; restore the website-only Ember ammo points omitted by v68.
  if (sourceVersion < 73 && attackDefense?.platformMaps?.pc) {
    const pcMaps = attackDefense.platformMaps.pc
    const skyport = pcMaps.skyport ? withSkyportPcAttackDefense(pcMaps.skyport) : undefined
    const ember = pcMaps.ember && sourceVersion >= 68 ? restorePcOrdinaryEmberWebAmmo(pcMaps.ember) : pcMaps.ember
    if (ember !== pcMaps.ember || skyport !== pcMaps.skyport) {
      attackDefense.platformMaps = { ...attackDefense.platformMaps, pc: { ...pcMaps,
        ...(skyport ? { skyport } : {}), ...(ember ? { ember } : {}) } }
      attackDefense.maps = attackDefense.platformMaps.pc!
      attackDefense.updatedAt = Date.now()
    }
  }
  // v74 applies the four independently sourced built-in Derail profiles once.
  if (sourceVersion < 74) {
    for (const [mode, profile] of [['attack-defense', attackDefense], ['winner-takes-all', winner]] as const) {
      const currentMaps = profile?.platformMaps
      if (!profile || !currentMaps) continue
      const nextMaps = { ...currentMaps }
      let changed = false
      for (const platform of ['pc', 'mobile'] as const) {
        const platformMaps = currentMaps[platform]
        if (!platformMaps) continue
        const current = platformMaps.brokentrack
        const desired = brokentrackModeDefaults(mode, platform)
        const previous = mode === 'attack-defense'
          ? syncModeMapFromAttackDefense('brokentrack', stagesForPlatform(platform).brokentrack, propsForPlatform(platform), deployForPlatform(platform))
          : modeMapFromOfficial('brokentrack', (platform === 'pc' ? winnerTakesAllOfficial : mobileWinnerTakesAllOfficial).maps.brokentrack as unknown as OfficialModeMapData)
        const updated = current ? mergeBrokentrackGameplay(current, normalizeMapOverride('brokentrack', previous), desired) : desired
        if (updated === current) continue
        nextMaps[platform] = { ...platformMaps, brokentrack: updated }
        changed = true
      }
      if (changed) {
        profile.platformMaps = nextMaps
        profile.maps = nextMaps.pc ?? profile.maps
        profile.updatedAt = Date.now()
      }
    }
  }
  if (sourceVersion < 75) {
    for (const [mode, profile] of [['attack-defense', attackDefense], ['winner-takes-all', winner]] as const) {
      if (!profile?.platformMaps?.mobile) continue
      const maps = { ...profile.platformMaps.mobile }
      for (const id of mobileClientIds) {
        const base = mode === 'attack-defense'
          ? syncModeMapFromAttackDefense(id, stagesForPlatform('mobile')[id], propsForPlatform('mobile'), deployForPlatform('mobile'))
          : modeMapFromOfficial(id, mobileWinnerTakesAllOfficial.maps[id] as unknown as OfficialModeMapData, true)
        const desired = normalizeMapOverride(id, withMobileClient(base, mode))
        maps[id] = maps[id] ? migrateMobileClient(maps[id], normalizeMapOverride(id, base), desired,
          normalizeMapOverride(id, withPhoneUpdate(desired, mode))) : desired
      }
      profile.platformMaps = { ...profile.platformMaps, mobile: maps }
    }
  }
  // 只校正 PC 胜者的旧内置数据，后续用户修改不再重复同步。
  if (sourceVersion < 76 && winner?.platformMaps?.pc) {
    const maps = winner.platformMaps.pc
    const flashpoint = maps.flashpoint && withFlashpointPcDeploymentReview(maps.flashpoint)
    const mine = maps.brokentrack?.spawns.find(s => s.uid === 'spawn_wta_pc_brokentrack_s2_attack_1pf9i5y'
      && s.stageId === 'S2' && s.side === 'attack' && s.name === '进攻方二号二号矿场入口')
    if (mine) {
      mine.name = '进攻方二号矿场入口'
      maps.brokentrack.updatedAt = Date.now()
    }
    if (mine || flashpoint !== maps.flashpoint) {
      if (flashpoint) maps.flashpoint = flashpoint
      winner.maps = maps
      winner.updatedAt = Date.now()
    }
  }
  if (sourceVersion < 77 && winner?.platformMaps?.pc?.stormeye) {
    const maps = winner.platformMaps.pc
    const stormeye = withStormeyePcDeploymentReview(maps.stormeye)
    if (stormeye !== maps.stormeye) {
      maps.stormeye = stormeye
      winner.maps = maps
      winner.updatedAt = Date.now()
    }
  }
  if (sourceVersion < 79 && winner?.platformMaps?.pc?.skyport) {
    const maps = winner.platformMaps.pc
    // v78 已完成其余载具同步，不再重建用户删除的抢滩艇等刷新点。
    const skyport = sourceVersion < 78 ? withSkyportPcWinnerVehicles(maps.skyport) : reviewSkyportPcWinnerEvent(maps.skyport)
    if (skyport !== maps.skyport) {
      maps.skyport = skyport
      winner.maps = maps
      winner.updatedAt = Date.now()
    }
  }
  // v82 adds Flashpoint; v83 only restores the omitted mobile Ember props.
  if (sourceVersion < 83) {
    for (const [mode, profile] of [['winner-takes-all', winner], ['attack-defense', attackDefense]] as const) {
      if (!profile?.platformMaps?.mobile) continue
      const maps = { ...profile.platformMaps.mobile }
      for (const id of phoneMapIds) {
        // Only v80-v82 lost these boxes. Earlier saves already had them:
        // use the normal three-way merge to respect deliberate deletions.
        if (id === 'ember' && sourceVersion >= 80 && maps.ember) {
          maps.ember = restoreEmberPhoneAmmo(maps.ember, mode)
          continue
        }
        if (sourceVersion >= (id === 'flashpoint' ? 82 : 81)) continue
        const base = mobileFactoryV79(id, mode)
        const previous = normalizeMapOverride(id, sourceVersion === 80 ? withPhoneUpdate(base, mode, 80) : base)
        const desired = normalizeMapOverride(id, withPhoneUpdate(base, mode))
        maps[id] = maps[id] ? migrateMobileClient(maps[id], previous, desired) : desired
      }
      profile.platformMaps = { ...profile.platformMaps, mobile: maps }
    }
  }
  // 仅替换攀升 PC 胜者的旧版部署说明，不重新挂载或重置已编辑的载具。
  for (const map of [winner?.platformMaps?.pc?.ascent, winner?.maps.ascent]) {
    if (map) map.notes = updateAscentPcDeploymentNote(map.notes)
  }
  // PC 胜者烬区：旧快照给 Hub1 和没有游戏显示名的 Hub3 都填了「公路」。
  // 只消除这对内置点的重名，不按载具或坐标猜测，也不覆盖已改名的点。
  for (const map of [winner?.platformMaps?.pc?.ember, winner?.maps.ember]) {
    if (!map) continue
    const hubs = map.spawns.filter(s => s.stageId === 'S1' && s.side === 'attack' && s.name === '公路')
    const hub3 = hubs.find(s => s.uid === 'spawn_wta_pc_ember_s1_attack_eydzbu')
    if (hub3 && hubs.some(s => s.uid === 'spawn_wta_pc_ember_s1_attack_1vfk3ss')) hub3.name = '南侧小路'
  }
  // The old 3D v47 defaults diverged from the release branch before its
  // incremental migrations (notably mobile props). Check the *input*, not
  // the migrated map; leave custom profiles and edited maps on the normal path.
  if (sourceVersion === 47 && store.profiles) {
    const factory = defaultStore()
    for (const defaults of factory.profiles) {
      const original = store.profiles.find(item => item?.id === defaults.id)
      const target = profiles.find(item => item.id === defaults.id)
      if (!original || !target) continue
      for (const platform of ['pc', 'mobile'] as const) {
        const maps = target.platformMaps?.[platform]
        if (!maps) continue
        for (const [id, current] of Object.entries(defaults.platformMaps?.[platform] ?? {})) {
          const saved = original.platformMaps?.[platform]?.[id]
          if (saved?.mapId === id && isUneditedV47Map(defaults.id, platform, saved)) {
            maps[id] = normalizeMapOverride(id, current)
          }
        }
      }
      target.maps = target.platformMaps?.pc ?? target.maps
    }
  }
  // v84: clone only the user's own S3, after all previous platform migrations.
  // Existing S4 edits and custom modes must not be overwritten on load.
  if (sourceVersion < 84) {
    for (const profile of [attackDefense, winner]) {
      if (!profile?.platformMaps) continue
      for (const platform of ['pc', 'mobile'] as const) {
        const maps = profile.platformMaps[platform]
        if (!maps?.flashpoint) continue
        const event = withFlashpointStageFour(maps.flashpoint)
        if (event === maps.flashpoint) continue
        maps.flashpoint = event
        profile.updatedAt = event.updatedAt
      }
      profile.maps = profile.platformMaps.pc ?? profile.maps
    }
  }
  return { version: MODE_STORAGE_VERSION, activeModeId, profiles }
}

/** 攻防与胜者为王均按游戏数据端隔离；自定义模式没有 platformMaps 时继续共用 maps。 */
export function modeUsesPlatformMaps(profile: Pick<GameModeProfile, 'id' | 'platformMaps'>): boolean {
  return profile.id === 'attack-defense' || profile.id === 'winner-takes-all' || Boolean(profile.platformMaps)
}

/** 统一获取指定游戏数据端的地图表，兼容尚未迁移的旧存储。 */
export function modeMapsForPlatform(
  profile: Pick<GameModeProfile, 'maps' | 'platformMaps'>,
  gameDataPlatform: GameDataPlatform,
): Record<string, ModeMapOverride> {
  return profile.platformMaps?.[gameDataPlatform] ?? profile.maps
}

export interface ModeConfigImportResult {
  mapId?: string
  gameDataPlatform?: GameDataPlatform
  store: ModeConfigStore
  profileId: string
  kind: 'backup' | 'official'
}

function mergeImportedMaps(
  current: Record<string, ModeMapOverride>,
  incoming: Record<string, ModeMapOverride>,
  zonesOnly: boolean,
): Record<string, ModeMapOverride> {
  const maps = { ...current }
  for (const [mapId, imported] of Object.entries(incoming)) {
    const existing = current[mapId]
    if (existing && zonesOnly) {
      const zones = [...existing.zones]
      for (const zone of imported.zones) {
        const objective = imported.objectives.find((point) => point.captureZoneUid === zone.uid)
        const targets = existing.zones.filter((item) => item.stageId === zone.stageId && (
          item.uid === zone.uid || (zone.role !== 'capture' && zone.role !== 'custom' && item.role === zone.role)
          || (objective && existing.objectives.some((point) => point.stageId === objective.stageId
            && point.name === objective.name && point.captureZoneUid === item.uid))
        ))
        if (targets.length !== 1) throw new Error(`${mapId} ${zone.name}：无法唯一匹配现有区域，请使用完整地图导入。`)
        const target = targets[0]
        zones[zones.findIndex((item) => item.uid === target.uid)] = { ...target, points: zone.points }
      }
      maps[mapId] = { ...existing, zones, updatedAt: Date.now() }
      continue
    }
    if (zonesOnly) throw new Error(`${mapId}：没有现有地图可供区域更新。`)
    maps[mapId] = imported
  }
  return maps
}

/**
 * 同时接收编辑器完整备份与“导出正式数据”文件。
 * 正式数据只更新文件中包含的模式/地图；攻防数据写入当前选择的数据端。
 */
export function importModeConfigData(
  currentStore: ModeConfigStore,
  value: unknown,
  gameDataPlatform: GameDataPlatform = 'pc',
): ModeConfigImportResult | null {
  const backup = normalizeModeConfigStore(value)
  if (backup) {
    return {
      store: backup,
      profileId: backup.profiles[0]?.id ?? 'attack-defense',
      kind: 'backup',
    }
  }

  if (!value || typeof value !== 'object') return null
  const source = value as {
    format?: unknown
    importScope?: unknown
    gameDataPlatform?: unknown
    mode?: { id?: unknown; name?: unknown; description?: unknown }
    maps?: unknown
  }
  if (
    source.format !== 'deltaforce-map-mode'
    || !source.mode
    || typeof source.mode.id !== 'string'
    || !source.mode.id.trim()
    || typeof source.mode.name !== 'string'
    || !source.maps
    || typeof source.maps !== 'object'
    || Array.isArray(source.maps)
  ) return null

  if (source.gameDataPlatform != null && source.gameDataPlatform !== 'pc' && source.gameDataPlatform !== 'mobile') {
    throw new Error('文件中的游戏数据端无效。')
  }
  gameDataPlatform = source.gameDataPlatform as GameDataPlatform | undefined ?? gameDataPlatform

  const importedMaps: Record<string, ModeMapOverride> = {}
  try {
    for (const map of MAPS) {
      const rawMap = (source.maps as Record<string, unknown>)[map.id]
      if (rawMap == null) continue
      if (!rawMap || typeof rawMap !== 'object') return null
      const official = rawMap as Partial<OfficialModeMapData>
      if (!Array.isArray(official.stages) || !Array.isArray(official.props) || !official.deploy || typeof official.deploy !== 'object') return null
      importedMaps[map.id] = modeMapFromOfficial(map.id, official as OfficialModeMapData)
    }
  } catch (error) {
    throw new Error(`地图数据导入失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (Object.keys(importedMaps).length === 0) return null

  const now = Date.now()
  const zonesOnly = source.importScope === 'zones'
  const profileId = source.mode.id.trim()
  const existing = currentStore.profiles.find((profile) => profile.id === profileId)
  let importedProfile: GameModeProfile
  if (profileId === 'attack-defense' || profileId === 'winner-takes-all') {
    const base = existing ?? createModeProfile(source.mode.name.trim() || '攻防模式', profileId)
    const pcMaps = base.platformMaps?.pc ?? base.maps
    const mobileMaps = base.platformMaps?.mobile ?? structuredClone(base.maps)
    const targetMaps = mergeImportedMaps(
      gameDataPlatform === 'pc' ? pcMaps : mobileMaps,
      importedMaps,
      zonesOnly,
    )
    importedProfile = {
      ...base,
      name: source.mode.name.trim() || base.name,
      description: typeof source.mode.description === 'string' ? source.mode.description : base.description,
      maps: gameDataPlatform === 'pc' ? targetMaps : pcMaps,
      platformMaps: {
        ...base.platformMaps,
        pc: gameDataPlatform === 'pc' ? targetMaps : pcMaps,
        mobile: gameDataPlatform === 'mobile' ? targetMaps : mobileMaps,
      },
      updatedAt: now,
    }
  } else {
    const base = existing ?? createModeProfile(source.mode.name.trim() || '未命名模式', profileId)
    importedProfile = {
      ...base,
      name: source.mode.name.trim() || base.name,
      description: typeof source.mode.description === 'string' ? source.mode.description : base.description,
      maps: mergeImportedMaps(base.maps, importedMaps, zonesOnly),
      updatedAt: now,
    }
  }

  const profiles = existing
    ? currentStore.profiles.map((profile) => profile.id === profileId ? importedProfile : profile)
    : [...currentStore.profiles, importedProfile]
  return {
    store: { ...currentStore, version: MODE_STORAGE_VERSION, profiles },
    profileId,
    kind: 'official',
    mapId: Object.keys(importedMaps)[0],
    gameDataPlatform,
  }
}

export function loadModeConfigStore(): ModeConfigStore {
  try {
    const raw = localStorage.getItem(MODE_CONFIG_STORAGE_KEY)
    if (!raw) return defaultStore()
    const parsed = JSON.parse(raw) as { version?: unknown }
    const normalized = normalizeModeConfigStore(parsed)
    if (!normalized) {
      console.warn('[mode-config] 存档来自更新版本或无法识别，保留原始内容。')
      return defaultStore()
    }
    // 迁移不能只停留在当前窗口内存中，否则其他正式版/编辑器窗口仍可能
    // 用旧存储内容覆盖新数据。版本发生变化时立即写回规范化结果。
    if (Number(parsed.version ?? 1) < normalized.version && localStorage.getItem(MODE_CONFIG_STORAGE_KEY) === raw) {
      saveModeConfigStore(normalized)
    }
    return normalized
  } catch (error) {
    console.warn('[mode-config] 读取失败，将使用默认草稿', error)
    return defaultStore()
  }
}

export function saveModeConfigStore(store: ModeConfigStore): boolean {
  try {
    if (store.version !== MODE_STORAGE_VERSION) return false
    // App and the standalone editor both autosave after mount. Recheck here
    // as well: another tab may have upgraded storage since the last read.
    const raw = localStorage.getItem(MODE_CONFIG_STORAGE_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<ModeConfigStore>
      const version = Number(saved.version ?? 1)
      if (!Number.isSafeInteger(version) || version < 1 || version > MODE_STORAGE_VERSION ||
        !Array.isArray(saved.profiles) || !saved.profiles.some(item => item?.id && typeof item.name === 'string')) return false
    }
    localStorage.setItem(MODE_CONFIG_STORAGE_KEY, JSON.stringify(store))
    return true
  } catch (error) {
    console.warn('[mode-config] 保存失败', error)
    return false
  }
}

/** 保存并主动通知已打开的正式版窗口立即应用模式配置。 */
export function publishModeConfigStore(store: ModeConfigStore): boolean {
  if (!saveModeConfigStore(store)) return false
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(MODE_CONFIG_SYNC_CHANNEL)
    channel.postMessage(store)
    channel.close()
  }
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage({ type: MODE_CONFIG_SYNC_MESSAGE, store }, '*')
  }
  return true
}

/**
 * 将编辑器模型转换为项目正式版直接使用的 StageConfig / MAP_PROPS / DEPLOY 数据形状。
 * uid、权限等编辑器元数据不会混入运行时配置。
 */
type BuiltOfficialModeMap = RuntimeModeMapData['map']

function formatModeConfigIssues(mapName: string, issues: ModeConfigIssue[]): string {
  const details = issues.map((issue) => {
    const stage = issue.stageId ? ` ${issue.stageId}` : ''
    const related = issue.relatedUid ? `（关联 ${issue.relatedUid}）` : ''
    return `${mapName}${stage} · ${issue.message}${related}`
  })
  return `地图数据校验失败：${details.join('；')}`
}

/** 将单张模式地图转换为运行时数据；已知关联问题只影响对应实体。 */
function buildRuntimeModeMap(
  mapId: string,
  config: ModeMapOverride,
  gameDataPlatform: GameDataPlatform,
  modeId: string,
): BuiltOfficialModeMap {
  const baseStages = mapId === 'skyport' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
    ? skyportPcHotfix.commanderDraft.stages as unknown as StageConfig[]
    : stagesForPlatform(gameDataPlatform)[mapId] ?? []
  const validZone = (zone: ModeZone) => zone.points.length >= 3
    && zone.points.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng))
  const usableZones = config.zones.filter(validZone)
  const zoneByUid = new Map(usableZones.map((zone) => [zone.uid, zone]))
  const zoneForObjective = (point: ModeObjectivePoint): ModeZone | undefined => {
    if (!point.captureZoneUid) return undefined
    const zone = zoneByUid.get(point.captureZoneUid)
    return zone?.stageId === point.stageId ? zone : undefined
  }

  const stages = config.stages.map((definition): StageConfig => {
    const base = baseStages.find((stage) => stage.id === definition.id)
    const zones = usableZones.filter((zone) => zone.stageId === definition.id)
    const objectives = config.objectives.filter((point) => point.stageId === definition.id)
    const attackSpawns = config.spawns.filter((spawn) => spawn.stageId === definition.id && spawn.side === 'attack')
    const defenseSpawns = config.spawns.filter((spawn) => spawn.stageId === definition.id && spawn.side === 'defense')
    const frontline = zones.find((zone) => zone.role === 'frontline')
    const attackBase = zones.find((zone) => zone.role === 'attack-base')
    const defenseBase = zones.find((zone) => zone.role === 'defense-base')
    return {
      id: definition.id,
      label: definition.label,
      zone: frontline ? { name: frontline.name, latlngs: frontline.points } : null,
      spawns: [...attackSpawns, ...defenseSpawns].map((spawn) => ({
        uid: spawn.uid,
        stageId: definition.id,
        name: spawn.name,
        side: spawn.side,
        lat: spawn.lat,
        lng: spawn.lng,
      })),
      attackBaseZone: attackBase?.points ?? [],
      defenseBaseZone: defenseBase?.points ?? [],
      points: objectives.map((point) => ({
        name: point.name,
        note: point.note,
        icon: point.icon,
        lat: point.lat,
        lng: point.lng,
        // 运行时保留据点标记；坏关联只让该据点的占领区为空。
        capturable: zoneForObjective(point)?.points ?? [],
      })),
      attackSpawns: attackSpawns.map((spawn) => [spawn.lat, spawn.lng]),
      defenseSpawns: defenseSpawns.map((spawn) => [spawn.lat, spawn.lng]),
      attackSpawnNames: attackSpawns.map((spawn) => spawn.name),
      defenseSpawnNames: defenseSpawns.map((spawn) => spawn.name),
      attackVehicles: mapId === 'ascent' && gameDataPlatform === 'pc' && modeId === 'attack-defense'
        ? ascentPcAttackDefenseStageVehicles(definition.id, 'attack') : mapId === 'ember' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
        ? emberPcCommanderStageVehicles(definition.id, 'attack') : mapId === 'trench' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
        ? trenchPcCommanderStageVehicles(definition.id, 'attack') : pcOrdinaryStageVehicles(mapId, gameDataPlatform, modeId, definition.id, 'attack') ?? base?.attackVehicles ?? [],
      defenseVehicles: mapId === 'ascent' && gameDataPlatform === 'pc' && modeId === 'attack-defense'
        ? ascentPcAttackDefenseStageVehicles(definition.id, 'defense') : mapId === 'ember' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
        ? emberPcCommanderStageVehicles(definition.id, 'defense') : mapId === 'trench' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
        ? trenchPcCommanderStageVehicles(definition.id, 'defense') : pcOrdinaryStageVehicles(mapId, gameDataPlatform, modeId, definition.id, 'defense') ?? base?.defenseVehicles ?? [],
    }
  })

  const deploy: Record<string, StageDeploy> = {}
  for (const stage of stages) {
    const stageSpawns = config.spawns.filter((spawn) => spawn.stageId === stage.id)
    const entries = (side: Side): DeployVehicleEntry[] => stageSpawns
      .filter((spawn) => spawn.side === side && spawn.vehicleDeploy)
      .flatMap((spawn) => spawn.deployVehicles.map((vehicle) => ({ ...structuredClone(vehicle), deployCount: normalizeDeploymentCount(vehicle.deployCount), spawnUid: spawn.uid, note: spawn.name })))
    deploy[stage.id] = { attack: entries('attack'), defense: entries('defense') }
  }

  const refreshPointIds = new Set(config.vehicleRefreshPoints.map((point) => point.uid))
  const vehicleRefreshRules = config.vehicleRefreshRules
    .filter((rule) => Boolean(rule.refreshPointUid) && refreshPointIds.has(rule.refreshPointUid))
    .map(({ verification: _verification, ...rule }) => ({
      ...rule,
      trigger: { ...rule.trigger },
      vehicle: { ...rule.vehicle },
    }))

  const mobileRules = gameDataPlatform === 'mobile' && (mobileClientIds.some(id => id === mapId) || phoneMapIds.some(id => id === mapId))
  const skyportCommander = mapId === 'skyport' && gameDataPlatform === 'pc' && modeId === 'winner-takes-all'
  if ((mapId === 'brokentrack' || mobileRules || skyportCommander) && (modeId === 'attack-defense' || modeId === 'winner-takes-all')) {
    const pointsByUid = new Map(config.vehicleRefreshPoints.map((point) => [point.uid, point]))
    for (const [currentStageIndex, stage] of stages.entries()) {
      stage.attackVehicles = []
      stage.defenseVehicles = []
      for (const rule of vehicleRefreshRules) {
        if (rule.action !== 'refresh' || !isVehicleRefreshRuleInStage(rule, { stages, currentStageIndex })) continue
        const point = pointsByUid.get(rule.refreshPointUid)!
        const { name, badge, category, icon } = rule.vehicle
        const entries = rule.side === 'attack' ? stage.attackVehicles : stage.defenseVehicles
        const pos: [number, number] = [point.lat, point.lng]
        entries.push({ name, badge, category, icon, trigger: refreshTriggerLabel(rule.trigger), pos, posList: [pos] })
      }
    }
  }

  return {
    stages,
    props: config.props.map((prop) => ({
      name: prop.name,
      icon: prop.icon,
      lat: prop.lat,
      lng: prop.lng,
      stage: prop.stageId === '*' ? '' : prop.stageId,
      ...(prop.zipline ? { zipline: { ...prop.zipline } } : {}),
      ...(prop.airSupply ? { airSupply: { ...prop.airSupply } } : {}),
    })),
    deploy,
    vehicleRefreshPoints: config.vehicleRefreshPoints.map(({ verification: _verification, ...point }) => point),
    vehicleRefreshRules,
  }
}

export function buildRuntimeModeData(
  profile: GameModeProfile,
  gameDataPlatform: GameDataPlatform = 'pc',
  mapId: string,
): RuntimeModeMapData {
  const profileMaps = modeMapsForPlatform(profile, gameDataPlatform)
  const config = profileMaps[mapId] ?? emptyModeMapOverride(mapId)
  const issues = validateModeMapConfig(mapId, config)
  const map = buildRuntimeModeMap(mapId, config, gameDataPlatform, profile.id)
  if (mapId === 'brokentrack' && (profile.id === 'attack-defense' || profile.id === 'winner-takes-all')) {
    map.props = map.props.map(brokentrackGunMarker)
  }
  return { map, issues }
}

export function buildOfficialModeData(
  profile: GameModeProfile,
  gameDataPlatform: GameDataPlatform = 'pc',
  mapId?: string,
) {
  const maps: Record<string, BuiltOfficialModeMap> = {}
  const targetMaps = mapId ? MAPS.filter((map) => map.id === mapId) : MAPS
  const profileMaps = modeMapsForPlatform(profile, gameDataPlatform)
  for (const map of targetMaps) {
    const config = profileMaps[map.id] ?? emptyModeMapOverride(map.id)
    const issues = validateModeMapConfig(map.id, config)
    if (issues.length > 0) throw new Error(formatModeConfigIssues(map.name, issues))
    maps[map.id] = buildRuntimeModeMap(map.id, config, gameDataPlatform, profile.id)
  }

  return {
    format: 'deltaforce-map-mode',
    schemaVersion: 2,
    gameDataPlatform,
    mode: { id: profile.id, name: profile.name, description: profile.description },
    maps,
  }
}
