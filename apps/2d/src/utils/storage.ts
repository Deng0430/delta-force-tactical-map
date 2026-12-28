import type { PersistedAppState } from '../types'
import { TEAMS } from '../config/operators'
import { orderTypeOf } from '../config/routes'
import { DEPLOY_VEHICLE_CATALOG } from '../config/deployVehicles'
import { CUSTOM_VEHICLES } from '../config/customVehicles'
import { APP_STORAGE_KEY, APP_STORAGE_VERSION, createTacticalStorage, type LegacyStorageContext } from '../../../../packages/core/src/tactical-storage'

export { APP_STORAGE_KEY, APP_STORAGE_VERSION, normalizeDrawingGeoJson, tacticalBucketKey, tacticalContextKey } from '../../../../packages/core/src/tactical-storage'

// Both entry points share catalogs and serialization, never the other origin's storage.
export const tacticalStorage = createTacticalStorage({
  teams: TEAMS,
  deployVehicles: DEPLOY_VEHICLE_CATALOG,
  customVehicles: CUSTOM_VEHICLES,
  defaultRouteLineStyle: (order) => orderTypeOf(order).lineStyle,
})

export const {
  emptyWargameState, createEmptyMapState, snapshotTacticalBucket,
  normalizeTacticalBucket, syncActiveTacticalBucket, applyTacticalBucket, createTacticalRound,
  vehiclesBucketOf, buildingsBucketOf, operatorsBucketOf, connectionsBucketOf, teamsBucketOf,
  routesBucketOf, fieldSupportsBucketOf, normalizeTacticalRoute, wargameOf,
} = tacticalStorage

function legacyStorageContext(): LegacyStorageContext {
  const gameDataPlatform = localStorage.getItem('deltaforce-game-data-platform') === 'mobile' ? 'mobile' : 'pc'
  try {
    const modeStore = JSON.parse(localStorage.getItem('deltaforce-mode-configs-v1') ?? '{}') as { activeModeId?: unknown }
    return {
      gameDataPlatform,
      modeId: typeof modeStore.activeModeId === 'string' && modeStore.activeModeId ? modeStore.activeModeId : 'attack-defense',
    }
  } catch {
    return { gameDataPlatform, modeId: 'attack-defense' }
  }
}

export function loadState(): PersistedAppState | null {
  try {
    const raw = localStorage.getItem(APP_STORAGE_KEY)
    return raw ? tacticalStorage.decodePersistedState<PersistedAppState>(raw, legacyStorageContext) : null
  } catch (err) {
    console.warn('[storage] 读取失败，将使用默认数据', err)
    return null
  }
}

export function saveState(state: PersistedAppState): void {
  try {
    // A failed read of a newer board must not be followed by an autosave
    // of the empty fallback. The other window may have upgraded it meanwhile.
    const raw = localStorage.getItem(APP_STORAGE_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<PersistedAppState>
      const version = Number(saved.version)
      if (!Number.isSafeInteger(version) || version < 7 || version > APP_STORAGE_VERSION || !saved.maps) return
    }
    localStorage.setItem(APP_STORAGE_KEY, JSON.stringify(state))
  } catch (err) {
    console.warn('[storage] 保存失败', err)
  }
}
