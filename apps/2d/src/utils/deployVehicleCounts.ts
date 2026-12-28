import type { ModeDeployVehicle, VehicleSpawnerInfo } from '../types'
import ascent from '../config/ascentPcWinnerDeployData.json'
import brokentrack from '../config/brokentrackGameplayData.json'
import flashpoint from '../config/flashpointPcWinnerData.json'
import skyport from '../config/skyportPcWinnerData.json'
import stormeye from '../config/stormeyePcWinnerData.json'
import trench from '../config/trenchPcCommanderData.json'
import phoneReview from '../config/phoneReviewData.json'
import mobileFlashpoint from '../config/phoneFlashpointData.json'

/** 累计部署次数包含首次部署；旧配置缺省为 1，与同时可用数量 num 独立。 */
export function normalizeDeploymentCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : 1
}

// 只收录已核对的基地菜单。不要把无入口的车型额度或野外刷新规则当成部署载具。
type ReviewedVehicle = {
  deployCountKnown?: boolean
  clientSpawner: Pick<VehicleSpawnerInfo, 'mapId' | 'vehicleId' | 'singleUse' | 'sectorIndices' | 'spawnerIds'> & { section: string }
}
const reviewedVehicles: ReviewedVehicle[] = [
  ...ascent.deployments.filter(entry => ascent.confirmedDeploymentStages.includes(entry.stageId)).map(entry => entry.vehicle),
  ...brokentrack.maps['winner-takes-all'].pc.spawns.flatMap<ReviewedVehicle>(spawn => spawn.deployVehicles),
  ...flashpoint.deployments.map(entry => entry.vehicle),
  ...skyport.deployments.flatMap<ReviewedVehicle>(({ clientSpawner }) =>
    clientSpawner && !clientSpawner.singleUse ? [{ clientSpawner, deployCountKnown: false }] : []),
  ...stormeye.deployments.map(entry => entry.vehicle),
  ...trench.maps.trench.map.spawns.flatMap<ReviewedVehicle>(spawn => spawn.deployVehicles),
]
const flashpointSlots = Object.values(mobileFlashpoint).flatMap(({ flashpoint }) =>
  flashpoint.spawns.flatMap<ReviewedVehicle>(s => s.deployVehicles))

function matchDeployment(vehicles: ReviewedVehicle[], info: VehicleSpawnerInfo) {
  return vehicles.find(({ clientSpawner: source }) =>
    source.mapId === info.mapId && source.section === info.section
    && source.vehicleId === info.vehicleId && source.singleUse === info.singleUse
    && source.sectorIndices[0] === info.sectorIndices[0]
    && source.spawnerIds.length === info.spawnerIds.length && source.spawnerIds.every(id => info.spawnerIds.includes(id)))
}

function reviewedDeployment(info?: VehicleSpawnerInfo) {
  if (info?.platform !== 'pc' || info.sectorIndices.length !== 1) return undefined
  return matchDeployment(reviewedVehicles, info)
}

function isEmberAtv(info?: VehicleSpawnerInfo): boolean {
  return info?.platform === 'pc' && info.mapId === 602 && info.section === 'standard'
    && info.sectorIndices.length === 1 && info.sectorIndices[0] === 0 && info.vehicleId === 1103007 && !info.singleUse
}

export function hasConfirmedDeployment(info?: VehicleSpawnerInfo): boolean {
  return isEmberAtv(info) || Boolean(reviewedDeployment(info))
}

/** 实战确认的是可再次部署，不是无限次。其他未启用单次限制的来源仍需逐项核实。 */
export function hasConfirmedRepeatDeployment(info?: VehicleSpawnerInfo): boolean {
  // 临界点小鸟的 Camp 生成器没有次数开关，但 Standard 实际限额为 2，不能只看 singleUse。
  return isEmberAtv(info) || reviewedDeployment(info)?.deployCountKnown === false
}

type DeploymentCount = Pick<ModeDeployVehicle, 'deployCount' | 'deployCountKnown' | 'clientSpawner'>

/** A disabled limit is not a verified repeat count. Check the final card:
 * a directly linked Camp slot can have a separate Standard quota. */
export function mobileLimitDisabled(info?: VehicleSpawnerInfo): boolean {
  if (info?.platform !== 'mobile' || info.singleUse !== false
    || info.positionStatus !== 'mobile-level-verified' || info.cooldownStatus !== 'mobile-template-verified'
    || info.sectorIndices.length !== 1) return false
  if (info.mapId === 75 || info.mapId === 603) {
    return !info.conditionKeys.length && matchDeployment(flashpointSlots, info)?.deployCountKnown === false
  }
  if (info.section !== 'standard') return false
  const review = phoneReview[String(info.mapId) as keyof typeof phoneReview]
  const key = [info.sectorIndices[0], info.vehicleId, ...info.spawnerIds.slice().sort()].join(':')
  return review?.limitsOff.includes(key) ?? false
}

export function deploymentCountLabel(vehicle: DeploymentCount): string {
  if (vehicle.deployCountKnown !== false) return String(normalizeDeploymentCount(vehicle.deployCount))
  if (mobileLimitDisabled(vehicle.clientSpawner)) return '未限次'
  return hasConfirmedRepeatDeployment(vehicle.clientSpawner) ? '可重复' : '待确认'
}

export function deploymentCountTitle(vehicle: DeploymentCount): string {
  if (vehicle.deployCountKnown === false) {
    if (mobileLimitDisabled(vehicle.clientSpawner)) return '手游配置未启用次数限制，仍受冷却和全局载具规则约束。'
    return hasConfirmedRepeatDeployment(vehicle.clientSpawner)
      ? '载具损失后，冷却结束可再次部署。'
      : '客户端配置的累计部署次数待核实'
  }
  if (hasConfirmedDeployment(vehicle.clientSpawner)) {
    const count = normalizeDeploymentCount(vehicle.deployCount)
    return count === 1 ? '仅可部署 1 次。' : `累计 ${count} 次，包含首次部署，之后还可部署 ${count - 1} 次。`
  }
  return vehicle.clientSpawner?.singleUse
    ? '采用客户端配置的次数上限。计数范围和阶段重置待核实'
    : '包含首次部署；例如2次表示首次部署后可再部署1次。'
}
