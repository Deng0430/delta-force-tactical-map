import type { GameDataPlatform } from './gameDataPlatform'
import { vehicleLegendAssetUrl } from './vehicleLegendAssets'

type Point = [number, number]

// PC 天际港 MapID 616，Dday_Breakthrough / BP_SplinePathQXY35。
// 按关卡键顺序投影到 [lat, lng]；切线仅旋转、缩放，不平移。键间距均为 1，
// 每个键的进入和离开切线一致，最后一段按原始闭环回到第一个键。
const knots: { point: Point; tangent: Point }[] = [
  { point: [-118.514852, 139.175344], tangent: [28.001243, 24.714625] },
  { point: [-86.291556, 127.863685], tangent: [33.624231, -37.806912] },
  { point: [-79.162980, 89.109769], tangent: [-29.012446, -19.676923] },
  { point: [-112.519236, 102.292797], tangent: [-27.314495, 28.723279] },
]

const steps = 64
const path = knots.flatMap((a, i) => {
  const b = knots[(i + 1) % knots.length]
  return Array.from({ length: steps }, (_, j): Point => {
    const t = j / steps
    const h = t * t * (3 - 2 * t)
    const hermite = (axis: 0 | 1) => (1 - h) * a.point[axis] + h * b.point[axis]
      + t * (1 - t) ** 2 * a.tangent[axis] - t * t * (1 - t) * b.tangent[axis]
    return [hermite(0), hermite(1)]
  })
})
path.push(path[0])

// 每段取一处远离据点、补给站和生成点的位置，沿航线的切向标示方向。
const arrows = [0.5625, 0.28125, 0.34375, 0.59375].map((fraction, i) => {
  const index = Math.round((i + fraction) * steps)
  const before = path[index - 1], after = path[index + 1]
  return { position: path[index], angle: Math.atan2(after[1] - before[1], after[0] - before[0]) * 180 / Math.PI }
})

const flight = {
  stageId: 'S4',
  path, arrows,
  // BP_SkylinePortGPActorQXY35 / 1301010：生成器不在巡航线上，不能作为航线节点。
  spawn: [-109.49382, 143.61901] as Point,
  iconUrl: vehicleLegendAssetUrl('ymfg')!,
  speedKmh: 130,
  respawnSeconds: 60,
}

export type OspreyFlight = typeof flight

/** 地图级配置，供战术板、编辑器和跨阶段导出共用。 */
export function skyportOspreyFor(mapId: string, platform: GameDataPlatform, modeId: string) {
  return mapId === 'skyport' && platform === 'pc' && modeId === 'winner-takes-all' ? flight : null
}

/** 大事件阶段才显示航线、生成点和图层开关。 */
export function ospreyAtStage(route: OspreyFlight | null, stageId: string | null | undefined) {
  return route && route.stageId === stageId ? route : null
}
