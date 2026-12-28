import type { ModeMapOverride } from '../types'
import { mergeModeMapSnapshot } from '../utils/mergeModeMapSnapshot'
import snapshot from './mobileClientData.json'

type BuiltInMode = keyof typeof snapshot
export const mobileClientIds = ['ember', 'fault', 'colosseum'] as const

export function withMobileClient(base: ModeMapOverride, mode: BuiltInMode): ModeMapOverride {
  const maps = snapshot[mode] as unknown as Partial<Record<string, ModeMapOverride>>
  const data = maps[base.mapId]
  return data ? { ...structuredClone(data), updatedAt: Date.now() } : base
}

// Saved cards and imported cards can have different property insertion order.
// Map entity order, unlike property order, is significant.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]))
  if (Array.isArray(b)) return false
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>
  return Object.keys(left).every(key => same(left[key], right[key]))
    && Object.keys(right).every(key => key in left || right[key] === undefined)
}

// Early S4 migrations sometimes cloned the S3 C2 zone UID. Match just that
// historical alias so the three-way comparison can still detect user edits.
function matchEmberCapture(map: ModeMapOverride, alias: string): ModeMapOverride {
  const point = map.objectives.find(p => p.uid === 'sync_ember_S4_objective-0')
  if (point?.captureZoneUid !== 'sync_ember_S4_point-0') return map
  return {
    ...map,
    zones: map.zones.map(z => z.uid === point.captureZoneUid ? { ...z, uid: alias } : z),
    objectives: map.objectives.map(p => p === point ? { ...p, captureZoneUid: alias } : p),
  }
}

/** Only the built-in mobile profiles. Treat linked edits as a unit. */
export function migrateMobileClient(current: ModeMapOverride, previous: ModeMapOverride, desired: ModeMapOverride, latest?: ModeMapOverride): ModeMapOverride {
  const content = ({ updatedAt: _, ...data }: ModeMapOverride) => data
  if (latest && same(content(current), content(latest))) return current
  if (same(content(current), content(previous))) return desired
  if (same(content(current), content(desired))) return current
  // A hand-authored/imported stage layout cannot safely inherit unrelated entities.
  if (!same(current.stages.map(s => s.id), previous.stages.map(s => s.id))) return current
  const alias = 'ember_S4:sync_ember_S3_point-1'
  if (current.mapId === 'ember' && current.objectives.some(p => p.uid === 'sync_ember_S4_objective-0' && p.captureZoneUid === alias)) {
    previous = matchEmberCapture(previous, alias)
    desired = matchEmberCapture(desired, alias)
  }
  const merged = mergeModeMapSnapshot(current, previous, desired)
  if (merged === current) return current
  // A shared point can split into several points. Keep customized/deleted rules
  // and their linked points together rather than resurrecting a removed rule.
  if (!same(current.vehicleRefreshPoints, previous.vehicleRefreshPoints)
    || !same(current.vehicleRefreshRules, previous.vehicleRefreshRules)) {
    merged.vehicleRefreshPoints = current.vehicleRefreshPoints
    merged.vehicleRefreshRules = current.vehicleRefreshRules
  }
  // Cards can move between hubs or split into multiple hubs. Never duplicate a
  // user-edited card at the new location, or restore one deleted from the old hub.
  for (const stage of current.stages) {
    for (const side of ['attack', 'defense'] as const) {
      const group = (map: ModeMapOverride) => map.spawns.filter(s => s.stageId === stage.id && s.side === side)
      const old = group(previous)
      const now = group(current)
      if (same(now, old)) continue
      merged.spawns = merged.spawns.map(s => s.stageId === stage.id && s.side === side
        ? now.find(entry => entry.uid === s.uid) ?? s : s)
    }
  }
  return merged
}
