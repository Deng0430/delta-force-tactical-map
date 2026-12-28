import { Box3 } from 'three'
import type { Vector3 } from 'three'

type GeoVertex = { lat: number; lng: number }
export interface GroundCircle {
  getLatLng: () => GeoVertex
  getRadius: () => number
}
export interface GroundOverlaySurface {
  readonly metersPerMapUnit: number
  readonly displayRevision: number
  readonly exaggeration: number
  toWorld: (lat: number, lng: number) => Vector3
  displayHeightVersionAt?: (x: number, z: number) => number | undefined
}

interface GroundSample extends GeoVertex {
  point: Vector3
  tileVersion?: number
}
export interface GroundPath {
  readonly points: readonly Vector3[]
  readonly bounds: Box3
  revision: number
}
interface CachedRing extends GroundPath {
  vertices: number[]
  samples: GroundSample[]
  terrainRevision: number
  exaggeration: number
  scale: number
}

const REGION_CLASSES = new Set(['demo-map-activity', 'demo-map-capture', 'demo-map-frontline'])
export function isGroundRegion(className?: string): boolean {
  return className != null && className.split(/\s+/).some(name => REGION_CLASSES.has(name))
}
export function isSupportRange<T extends { options: { className?: string }; getLatLng?: GroundCircle['getLatLng']; getRadius?: GroundCircle['getRadius'] }>(layer: T): layer is T & GroundCircle {
  return typeof layer.getLatLng === 'function' && typeof layer.getRadius === 'function' &&
    Boolean(layer.options.className?.split(/\s+/).includes('field-support-damage-range'))
}

/** World-space samples are shared by SVG and depth-tested lines. A camera move
 * only changes their projection. A terrain LOD change resamples affected tiles. */
export class GroundOverlayPaths {
  private readonly rings = new WeakMap<readonly GeoVertex[], Map<string, CachedRing>>()
  private readonly circles = new WeakMap<GroundCircle, { lat: number; lng: number; radius: number; scale: number; ring: GeoVertex[] }>()

  constructor(private readonly surface: GroundOverlaySurface) {}

  /** CRS.Simple circle radii are already in map units. Keep the original
   * horizontal radius; only Y follows the displayed terrain. */
  circle(layer: GroundCircle): GroundPath | null {
    const { lat, lng } = layer.getLatLng(), radius = layer.getRadius(), scale = this.surface.metersPerMapUnit
    if (!Number.isFinite(radius) || radius <= 0) return null
    let cached = this.circles.get(layer)
    if (!cached || cached.lat !== lat || cached.lng !== lng || cached.radius !== radius || cached.scale !== scale) {
      const count = Math.min(768, Math.max(32, Math.ceil(2 * Math.PI * radius * scale)))
      const ring = Array.from({ length: count }, (_, i) => {
        const angle = i * 2 * Math.PI / count
        return { lat: lat + Math.sin(angle) * radius, lng: lng + Math.cos(angle) * radius }
      })
      cached = { lat, lng, radius, scale, ring }; this.circles.set(layer, cached)
    }
    // These vertices are already spaced around the arc, not along its chords.
    return this.sample(cached.ring, true, Infinity)
  }

  sample(ring: readonly GeoVertex[], closed: boolean, spacing: number): GroundPath {
    let variants = this.rings.get(ring)
    if (!variants) this.rings.set(ring, variants = new Map())
    const key = `${closed}:${spacing}`
    const { metersPerMapUnit: scale, displayRevision, exaggeration } = this.surface
    const prior = variants.get(key)
    if (prior && prior.scale === scale && prior.vertices.length === ring.length * 2 &&
      ring.every((p, i) => p.lat === prior.vertices[i * 2] && p.lng === prior.vertices[i * 2 + 1])) {
      if (prior.terrainRevision !== displayRevision || prior.exaggeration !== exaggeration) {
        let changed = false
        for (const sample of prior.samples) {
          const version = this.surface.displayHeightVersionAt?.(sample.point.x, sample.point.z)
          if (prior.exaggeration === exaggeration && version != null && version === sample.tileVersion) continue
          const y = this.surface.toWorld(sample.lat, sample.lng).y
          if (y !== sample.point.y) { sample.point.y = y; changed = true }
          sample.tileVersion = version
        }
        prior.terrainRevision = displayRevision; prior.exaggeration = exaggeration
        if (changed) { prior.revision++; prior.bounds.setFromPoints(prior.samples.map(sample => sample.point)) }
      }
      return prior
    }

    const samples: GroundSample[] = []
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const steps = i === ring.length - 1 && !closed ? 1 : Math.min(2048,
        Math.max(1, Math.ceil(Math.hypot(a.lat - b.lat, a.lng - b.lng) * scale / spacing)))
      for (let j = 0; j < steps; j++) {
        const lat = a.lat + (b.lat - a.lat) * j / steps, lng = a.lng + (b.lng - a.lng) * j / steps
        const point = this.surface.toWorld(lat, lng)
        samples.push({ lat, lng, point, tileVersion: this.surface.displayHeightVersionAt?.(point.x, point.z) })
      }
    }
    const points = samples.map(s => s.point)
    const entry = { vertices: ring.flatMap(p => [p.lat, p.lng]), samples, points, bounds: new Box3().setFromPoints(points),
      revision: 0, terrainRevision: displayRevision, exaggeration, scale }
    variants.set(key, entry)
    return entry
  }
}
