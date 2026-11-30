/** Engine-independent contracts. Existing app storage schemas are not migrated by this module. */
export type { ArrowHeadStyle, CurveStyle, DashType, DrawSettings, EraserMode, LayerVisibility, PropVisibility, Side, ToolMode } from './tactical-controls'

export type GameDataPlatform = 'pc' | 'mobile'
export type MapPresentation = '2d' | '3d'
export interface TacticalContext {
  gameDataPlatform: GameDataPlatform
  modeId: string
  mapId: string
  stageId: string
  roundId: string
}
export interface MapPosition { lat: number; lng: number }
export interface ModelPosition { x: number; y: number; z: number }
export interface MapCalibration { originLat: number; originLng: number; metersPerMapUnit: number }
export type HeightReference =
  | { kind: 'absolute'; meters: number }
  | { kind: 'ground-relative'; meters: number }
  | { kind: 'surface-relative'; surfaceId: string; meters: number }

function finite(...values: number[]): void {
  if (!values.every(Number.isFinite)) throw new TypeError('Coordinates must be finite')
}
function calibration(c: MapCalibration): void {
  finite(c.originLat, c.originLng, c.metersPerMapUnit)
  if (c.metersPerMapUnit <= 0) throw new RangeError('Map scale must be positive')
}
/** Three.js convention: X east, Z south, Y unexaggerated reference altitude in metres. */
export function mapToModel(p: MapPosition, altitudeMeters: number, c: MapCalibration): ModelPosition {
  calibration(c); finite(p.lat, p.lng, altitudeMeters)
  return { x: (p.lng - c.originLng) * c.metersPerMapUnit, y: altitudeMeters, z: -(p.lat - c.originLat) * c.metersPerMapUnit }
}
export function modelToMap(p: ModelPosition, c: MapCalibration): MapPosition & { altitudeMeters: number } {
  calibration(c); finite(p.x, p.y, p.z)
  return { lat: c.originLat - p.z / c.metersPerMapUnit, lng: c.originLng + p.x / c.metersPerMapUnit, altitudeMeters: p.y }
}
/** Collision-free identity for new interfaces, NOT a replacement for existing persisted keys. */
export function contextIdentity(c: TacticalContext): string {
  const parts = [c.gameDataPlatform, c.modeId, c.mapId, c.stageId, c.roundId]
  if (!['pc', 'mobile'].includes(c.gameDataPlatform) || parts.some(p => typeof p !== 'string' || !p.length)) throw new TypeError('Incomplete tactical context')
  return JSON.stringify(parts)
}
export interface RendererCapabilities {
  presentation: MapPresentation
  mapIds: readonly string[]
  supportsHeight: boolean
}
