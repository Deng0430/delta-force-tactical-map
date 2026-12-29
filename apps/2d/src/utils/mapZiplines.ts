import type { GameDataPlatform } from '../config/gameDataPlatform'
import skyport from '../config/skyportPcHotfixData.json'
import type { MapProp } from '../types'

export * from '../../../../packages/core/src/map-ziplines'

/** Two S4 cables have a single saved XY marker. Expand only the unchanged original
 * anchors for the 3D view, without restoring deleted or edited props in storage. */
export function withSpatialZiplineAnchors(props: MapProp[], mapId: string, platform: GameDataPlatform, mode: string): MapProp[] {
  if (mapId !== 'skyport' || platform !== 'pc' || (mode !== 'attack-defense' && mode !== 'winner-takes-all')) return props
  const lower: MapProp[] = []
  for (const { lineId, lowerElevationMeters } of skyport.coincidentVerticalZiplineAnchors) {
    const original = skyport.eventZiplineProps.find((p) => p.zipline.lineId === lineId && p.zipline.endpoint === 'green')
    const matching = props.filter((p) => p.zipline?.lineId === lineId)
    if (!original || matching.length !== 1) continue
    const [top] = matching
    if (top.stage !== original.stage || top.lat !== original.lat || top.lng !== original.lng
      || top.icon !== original.icon || top.name !== original.name || top.zipline?.orientation !== 'vertical'
      || top.zipline.endpoint !== 'green' || top.zipline.elevationMeters !== original.zipline.elevationMeters) continue
    lower.push({ ...top, zipline: { ...top.zipline, endpoint: 'red', elevationMeters: lowerElevationMeters } })
  }
  return lower.length ? props.concat(lower) : props
}
