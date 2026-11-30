import type { GameDataPlatform } from './gameDataPlatform'
import type { MapProp, ModeMapOverride, ModeMapProp, Side, StageVehicle } from '../types'
import snapshot from './pcOrdinaryAttackDefenseData.json'
import { mergeModeMapSnapshot } from '../utils/mergeModeMapSnapshot'

interface PcOrdinarySnapshot {
  previousMap: ModeMapOverride
  map: ModeMapOverride
  previousStageVehicles: Array<{ id: string; attackVehicles: StageVehicle[]; defenseVehicles: StageVehicle[] }>
  official: { stages: Array<{ id: string; attackVehicles: StageVehicle[]; defenseVehicles: StageVehicle[] }> }
}

const maps = snapshot.maps as unknown as Record<string, PcOrdinarySnapshot>
export const PC_ORDINARY_ATTACK_DEFENSE_MAP_IDS = Object.keys(maps)

// The official map_jq.js jq_pc/烬区攻防 marks these seven legacy points;
// their actors were not recovered from the PC MapID33 files. Keep that distinction.
const emberWebAmmoUids = new Set([0, 1, 2, 3, 7, 8, 9].map((n) => `sync_ember_prop-${n}`))
const emberWebAmmo = maps.ember.previousMap.props.filter((prop) => prop.icon === 'q_gddyx' && emberWebAmmoUids.has(prop.uid))
  .map((prop): ModeMapProp => ({ ...prop, verification: 'draft' }))

function addMissingWebAmmo<T extends ModeMapProp>(props: T[], defaults: T[]): T[] {
  return [...props, ...structuredClone(defaults.filter((prop) => !props.some((existing) => existing.uid === prop.uid
    || (existing.icon === prop.icon && existing.stageId === prop.stageId
      && Math.hypot(existing.lat - prop.lat, existing.lng - prop.lng) < 1 / 4.6875))))]
}

export const emberPcOrdinaryWebAmmoProps: MapProp[] = emberWebAmmo.map(({ name, icon, lat, lng, stageId }) => ({
  name, icon, lat, lng, stage: stageId === '*' ? '' : stageId,
}))

function desiredMap(mapId: string, source: PcOrdinarySnapshot): ModeMapOverride {
  return mapId === 'ember' ? { ...source.map, props: addMissingWebAmmo(source.map.props, emberWebAmmo) } : source.map
}

/** Independent frozen defaults; never borrow a commander or mobile profile. */
export function pcOrdinaryAttackDefenseDefaults(mapId: string): ModeMapOverride | null {
  const source = maps[mapId]
  return source ? { ...structuredClone(desiredMap(mapId, source)), updatedAt: Date.now() } : null
}

/** Preserve pre-update fallback vehicles outside PC ordinary mode, including commander exports. */
export function pcOrdinaryStageVehicles(mapId: string, platform: GameDataPlatform, modeId: string, stageId: string, side: Side): StageVehicle[] | undefined {
  const source = platform === 'pc' ? maps[mapId] : undefined
  if (!source) return undefined
  const stages = modeId === 'attack-defense' ? source.official.stages : source.previousStageVehicles
  const stage = stages.find((stage) => stage.id === stageId)
  return stage ? structuredClone(side === 'attack' ? stage.attackVehicles : stage.defenseVehicles) : undefined
}

/** One-time, field-level migration for these four PC attack/defense maps only. */
export function withPcOrdinaryAttackDefense(current: ModeMapOverride, modeId: string, platform: GameDataPlatform): ModeMapOverride {
  const source = modeId === 'attack-defense' && platform === 'pc' ? maps[current.mapId] : undefined
  if (!source) return current
  return mergeModeMapSnapshot(current, source.previousMap, desiredMap(current.mapId, source))
}

/** One-time repair for saves that already passed v68; do not replace custom props. */
export function restorePcOrdinaryEmberWebAmmo(current: ModeMapOverride): ModeMapOverride {
  if (current.mapId !== 'ember' || !current.props.length) return current
  const props = addMissingWebAmmo(current.props, emberWebAmmo)
  return props.length === current.props.length ? current : { ...current, props, updatedAt: Date.now() }
}
