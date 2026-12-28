/** 2D keeps the full map catalog; 3D is an optional capability of a map. */
export const THREE_MAP_IDS: ReadonlySet<string> = new Set([
  'trench', 'ascent', 'flashpoint', 'stormeye', 'skyport', 'ember', 'brokentrack', 'fault', 'colosseum',
])
declare const __AVAILABLE_SCENES__: string[] | undefined
const available = typeof __AVAILABLE_SCENES__ === 'undefined' ? THREE_MAP_IDS : new Set(__AVAILABLE_SCENES__)
export function supportsThreeView(mapId: string): boolean { return THREE_MAP_IDS.has(mapId) && available.has(mapId) }
export function resolveMapPresentation(mapId: string, preferred: string): '2d' | '3d' {
  return supportsThreeView(mapId) && preferred === '3d' ? '3d' : '2d'
}
