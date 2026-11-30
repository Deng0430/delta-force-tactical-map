import type { ModeMapOverride } from '../types'
import { mergeModeMapSnapshot } from '../utils/mergeModeMapSnapshot'
import type { GameDataPlatform } from './gameDataPlatform'
import snapshot from './brokentrackGameplayData.json'

type BrokentrackMode = keyof typeof snapshot.maps
const maps = snapshot.maps as unknown as Record<BrokentrackMode, Record<GameDataPlatform, ModeMapOverride>>

export function brokentrackModeDefaults(mode: BrokentrackMode, platform: GameDataPlatform): ModeMapOverride {
  const map = structuredClone(maps[mode][platform])
  return {
    ...map,
    zones: map.zones.map((zone) => ({ ...zone, objectiveUid: zone.objectiveUid })),
    spawns: map.spawns.map((spawn) => ({ ...spawn, deployVehicles: spawn.deployVehicles.map((vehicle) =>
      ({ ...vehicle, legendKey: vehicle.legendKey })) })),
    updatedAt: Date.now(),
  }
}

/** Keep imported and user-edited points when the two original S1 rules are separated. */
export function mergeBrokentrackGameplay(current: ModeMapOverride, previous: ModeMapOverride, desired: ModeMapOverride): ModeMapOverride {
  const next = mergeModeMapSnapshot(current, previous, desired)
  if (next === current) return current

  const oldPoints = new Map(previous.vehicleRefreshPoints.map((point) => [point.uid, point]))
  const oldRules = new Map(previous.vehicleRefreshRules.map((rule) => [rule.uid, rule]))
  const currentRules = new Map(current.vehicleRefreshRules.map((rule) => [rule.uid, rule]))
  const currentPoints = new Map(current.vehicleRefreshPoints.map((point) => [point.uid, point]))
  const protectedPoints = new Set(current.vehicleRefreshPoints.filter((point) => {
    const old = oldPoints.get(point.uid)
    return old && (point.lat !== old.lat || point.lng !== old.lng || current.vehicleRefreshRules.some((rule) =>
      rule.refreshPointUid === point.uid && oldRules.get(rule.uid)?.refreshPointUid !== point.uid))
  }).map((point) => point.uid))

  const vehicleRefreshRules = next.vehicleRefreshRules.map((rule) => {
    const oldPointUid = currentRules.get(rule.uid)?.refreshPointUid
    return oldPointUid && protectedPoints.has(oldPointUid) ? { ...rule, refreshPointUid: oldPointUid } : rule
  })
  const inUse = new Set(vehicleRefreshRules.map((rule) => rule.refreshPointUid))
  const vehicleRefreshPoints = next.vehicleRefreshPoints
    .filter((point) => currentPoints.has(point.uid) || inUse.has(point.uid))
    .map((point) => protectedPoints.has(point.uid) ? currentPoints.get(point.uid)! : point)
  return { ...next, vehicleRefreshRules, vehicleRefreshPoints }
}
