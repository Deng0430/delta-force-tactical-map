import type { ModeMapOverride } from '../types'
import { mergeModeMapSnapshot } from '../utils/mergeModeMapSnapshot'
import snapshot from './skyportPcAttackDefenseData.json'

const previous = snapshot.previousMap as unknown as ModeMapOverride
const stock = snapshot.map as unknown as ModeMapOverride
// Mirror the optional keys restored by mode storage after JSON export/import.
const desired = { ...stock, spawns: stock.spawns.map((spawn) => ({ ...spawn,
  deployVehicles: spawn.deployVehicles.map((v) => ({ ...v, legendKey: v.legendKey })),
})), vehicleRefreshRules: stock.vehicleRefreshRules.map((rule) => ({ ...rule,
  vehicle: { ...rule.vehicle, legendKey: rule.vehicle.legendKey },
})) }

export function skyportPcAttackDefenseDefaults(): ModeMapOverride {
  return { ...structuredClone(desired), updatedAt: Date.now() }
}

interface VehicleCorrection {
  previousSpawnUid: string
  spawnUid: string
  previousIcon: string
  icon: string
}

const corrections: VehicleCorrection[] = [
  ...snapshot.evidence.vehicleIconMigrations.map((change) => ({ ...change, previousSpawnUid: change.spawnUid })),
  ...snapshot.evidence.relinkedVehicles.map((change) => ({ ...change, previousIcon: change.icon })),
]

const byValue = (input: unknown) => JSON.stringify(input, (_key, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)

function removeUneditedLegacyCard(map: ModeMapOverride, change: VehicleCorrection): ModeMapOverride {
  const from = map.spawns.find((spawn) => spawn.uid === change.previousSpawnUid)
  const source = previous.spawns.find((spawn) => spawn.uid === change.previousSpawnUid)
  const legacy = from?.deployVehicles.find((v) => v.icon === change.previousIcon)
  const stock = source?.deployVehicles.find((v) => v.icon === change.previousIcon)
  if (!from || !legacy || !stock || byValue(legacy) !== byValue(stock)) return map
  return { ...map, spawns: map.spawns.map((spawn) => spawn === from
    ? { ...spawn, deployVehicles: spawn.deployVehicles.filter((v) => v !== legacy) } : spawn) }
}

function alignLegacyCard(map: ModeMapOverride, change: VehicleCorrection): ModeMapOverride {
  const from = map.spawns.find((spawn) => spawn.uid === change.previousSpawnUid)
  const to = map.spawns.find((spawn) => spawn.uid === change.spawnUid)
  const card = from?.deployVehicles.find((vehicle) => vehicle.icon === change.previousIcon)
  if (!from || !to || !card) return map
  const spawns = map.spawns.map((spawn) => {
    if (from === to && spawn === from) return { ...spawn, deployVehicles: spawn.deployVehicles.map((v) => v === card ? { ...card, icon: change.icon } : v) }
    if (spawn === from) return { ...spawn, deployVehicles: spawn.deployVehicles.filter((v) => v !== card) }
    if (spawn === to) return { ...spawn, deployVehicles: [...spawn.deployVehicles, { ...card, icon: change.icon }] }
    return spawn
  })
  return { ...map, spawns }
}

/** Compare the same source card after its ID/Hub correction; keep custom fields and deletions. */
export function withSkyportPcAttackDefense(current: ModeMapOverride): ModeMapOverride {
  if (current.mapId !== 'skyport') return current
  let baseline = previous
  let aligned = current
  for (const change of corrections) {
    const target = aligned.spawns.find((spawn) => spawn.uid === change.spawnUid)
    // A user-created card in the corrected slot is already independent. Do not overwrite it.
    if (!target) continue
    if (target.deployVehicles.some((v) => v.icon === change.icon)) {
      aligned = removeUneditedLegacyCard(aligned, change)
      continue
    }
    baseline = alignLegacyCard(baseline, change)
    aligned = alignLegacyCard(aligned, change)
  }
  const updated = mergeModeMapSnapshot(aligned, baseline, desired)
  return updated === aligned && aligned !== current ? { ...updated, updatedAt: Date.now() } : updated
}
