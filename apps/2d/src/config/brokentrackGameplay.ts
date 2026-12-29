import type { MapProp, ModeMapOverride } from '../types'
import { mergeModeMapSnapshot } from '../utils/mergeModeMapSnapshot'
import type { GameDataPlatform } from './gameDataPlatform'
import snapshot from './brokentrackGameplayData.json'

type BrokentrackMode = keyof typeof snapshot.maps
const maps = snapshot.maps as unknown as Record<BrokentrackMode, Record<GameDataPlatform, ModeMapOverride>>

// Derail_Breakthrough_FixedWeapon: these two fixed guns flank B. The legacy
// stage labels split them between S1 and S2 even though both models persist.
// World Z is the gun base; the highest vertex of Shore_Main_Gun_3P is +2.77 m.
const bridgeGuns = [
  { stage: 'S1', lat: -125.46466607, lng: 188.12999062, baseZ: 20.328096 },
  { stage: 'S2', lat: -88.99088922, lng: 153.54211687, baseZ: 28.177307 },
]

/** Display correction only: leave edited stages, relocated guns and deletions intact. */
export function brokentrackGunMarker(prop: MapProp): MapProp {
  if (prop.icon !== 'q_afp' || prop.name !== '岸防炮') return prop
  const gun = bridgeGuns.find(g => Math.hypot(prop.lat - g.lat, prop.lng - g.lng) < 1e-6)
  if (!gun) return prop
  return { ...prop, stage: prop.stage === gun.stage ? '' : prop.stage, markerElevationMeters: gun.baseZ + 3.2 }
}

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
