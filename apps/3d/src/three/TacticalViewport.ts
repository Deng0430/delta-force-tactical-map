import type * as L from 'leaflet'
import type { PerspectiveCamera, Vector3 } from 'three'
import type { TrenchScene } from './TrenchScene'

/** Snapshot before the 3D layout expands the canvas under the toolbar. */
export function readFlatView(map: L.Map) {
  const { lat, lng } = map.getCenter()
  return { lat, lng, zoom: map.getZoom(), bearing: map.getBearing() }
}

// CRS.Simple has 2^zoom CSS pixels per map unit. The projection matrix
// already accounts for vertical FOV and camera zoom. Never use drawing-buffer pixels.
export function distanceAtZoom(camera: PerspectiveCamera, height: number, metersPerUnit: number, zoom: number) {
  return height * metersPerUnit * camera.projectionMatrix.elements[5] / (2 * 2 ** zoom)
}

export function zoomAtDistance(camera: PerspectiveCamera, height: number, metersPerUnit: number, distance: number) {
  return Math.log2(distanceAtZoom(camera, height, metersPerUnit, 0) / distance)
}

export function alignOrbitToFlatView(view: ReturnType<typeof readFlatView>, camera: PerspectiveCamera,
  controls: { target: Vector3; minDistance: number; maxDistance: number; update(): boolean },
  terrain: Pick<TrenchScene, 'toWorld' | 'metersPerMapUnit'>, height: number) {
  // A small window at maximum zoom or a tall one at minimum zoom can
  // exceed the normal orbit range. Extend only the limit needed on entry.
  const radius = Math.max(2, distanceAtZoom(camera, height, terrain.metersPerMapUnit, view.zoom))
  controls.minDistance = Math.min(controls.minDistance, radius)
  controls.maxDistance = Math.max(controls.maxDistance, radius)
  const angle = view.bearing * Math.PI / 180
  // A strictly vertical offset loses the compass heading in OrbitControls.
  const tilt = 1e-5
  controls.target.copy(terrain.toWorld(view.lat, view.lng))
  camera.position.set(Math.sin(angle) * tilt, 1, Math.cos(angle) * tilt).setLength(radius).add(controls.target)
  controls.update()
}
