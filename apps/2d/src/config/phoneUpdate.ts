import type { ModeMapOverride, ModeMapProp } from '../types'
import snapshot from './phoneUpdateData.json'
import review from './phoneReviewData.json'
import flashpoint from './phoneFlashpointData.json'

type Mode = keyof typeof snapshot
export const phoneMapIds = ['ascent', 'trench', 'ember', 'brokentrack', 'fault', 'flashpoint'] as const

// The phone's Cracked interactor packages only enumerate six ammo boxes.
// These seven in-town markers match the mobile gameplay capture. Keep the
// original mobile UIDs so a relocated marker is not added a second time.
const emberCityAmmo = [
  [0, -133.679, 111.164],
  [1, -107.974, 144.087],
  [2, -129.732, 132.277],
  [3, -106.402, 113.297],
  [7, -132.363, 141.404],
  [8, -117.798, 120.254],
  [9, -125.402, 121.594],
] as const

export function restoreEmberPhoneAmmo(map: ModeMapOverride, mode: Mode): ModeMapOverride {
  if (map.mapId !== 'ember' || !map.props.length) return map
  const prefix = mode === 'winner-takes-all' ? 'builtin_wta_ember_prop-' : 'sync_ember_prop-'
  const additions: ModeMapProp[] = []
  for (const [index, lat, lng] of emberCityAmmo) {
    const uid = prefix + index
    if (map.props.some(p => p.uid === uid || (p.icon === 'q_gddyx' && Math.hypot(p.lat - lat, p.lng - lng) < 0.2))) continue
    additions.push({ uid, stageId: '*', name: '固定弹药箱', icon: 'q_gddyx', lat, lng, verification: 'confirmed' })
  }
  return additions.length ? { ...map, props: [...map.props, ...additions], updatedAt: Date.now() } : map
}

/** Both sources are Android game data; the OS running the viewer is irrelevant. */
export function withPhoneUpdate(base: ModeMapOverride, mode: Mode, revision: 80 | 81 | 82 | 83 = 83): ModeMapOverride {
  if (base.mapId === 'flashpoint' && revision >= 82) {
    const data = flashpoint[mode].flashpoint as unknown as ModeMapOverride
    return { ...structuredClone(data), updatedAt: Date.now() }
  }
  const maps = snapshot[mode] as unknown as Partial<Record<string, ModeMapOverride>>
  const data = maps[base.mapId]
  if (!data) return base
  const map = { ...structuredClone(data), updatedAt: Date.now() }
  if (revision === 80) return map
  // Construct only the factory snapshot. The storage migration merges user changes by UID.
  const source = Object.values(review).find(row => row.mode === mode && row.id === map.mapId)
  if (!source) return map
  if (source.weapons.length) {
    const weapons = structuredClone(source.weapons) as ModeMapProp[]
    const remaining = new Map(weapons.map(p => [p.uid, p]))
    map.props = map.props.flatMap(p => {
      if (!['q_gdaap', 'q_hsp', 'q_gdjq', 'q_afp'].includes(p.icon)) return [p]
      const match = remaining.get(p.uid)
      remaining.delete(p.uid)
      return match ? [match] : []
    })
    map.props.push(...remaining.values())
  }
  for (const [uid, stage] of Object.entries(source.stages)) {
    const rule = map.vehicleRefreshRules.find(r => r.uid === uid)
    if (rule) rule.objective = stage
  }
  return revision >= 83 && map.mapId === 'ember' ? restoreEmberPhoneAmmo(map, mode) : map
}
