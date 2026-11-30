/** 2D keeps the full map catalog; 3D is an optional capability of a map. */
export const THREE_MAP_IDS: ReadonlySet<string> = new Set(['trench'])
export function supportsThreeView(mapId: string): boolean { return THREE_MAP_IDS.has(mapId) }
export function resolveMapPresentation(mapId: string, preferred: string): '2d' | '3d' {
  return supportsThreeView(mapId) && preferred === '3d' ? '3d' : '2d'
}
