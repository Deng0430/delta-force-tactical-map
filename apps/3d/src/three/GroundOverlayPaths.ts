import { Box3 } from 'three'
import type { Vector3 } from 'three'

type GeoVertex = { lat: number; lng: number; alt?: number }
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

export function isZiplinePath(className?: string): boolean {
  return className != null && /(?:^|\s)map-zipline-connection(?:$|\s)/.test(className)
}

/** Leaflet alt is an absolute world elevation (UE Z in metres), not a lift
 * above the terrain. Underground and negative coordinates are intentional. */
export function overlayWorldPoint(surface: GroundOverlaySurface, lat: number, lng: number, alt?: number) {
  const point = surface.toWorld(lat, lng)
  if (alt != null && Number.isFinite(alt)) point.y = alt * surface.exaggeration
  return point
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
  private readonly cables = new WeakMap<readonly GeoVertex[], GroundPath & {
    ends: GeoVertex[]; scale: number; exaggeration: number; terrainRevision: number
  }>()

  constructor(private readonly surface: GroundOverlaySurface) {}

  /** A cable connects its anchors directly. Legacy/custom endpoints with no
   * elevation fall back to the ground at that end only, never along the span. */
  zipline(ring: readonly GeoVertex[], heights?: readonly (number | null)[]): GroundPath {
    const { metersPerMapUnit: scale, exaggeration, displayRevision: terrainRevision } = this.surface
    const prior = this.cables.get(ring)
    if (prior && prior.scale === scale && prior.exaggeration === exaggeration && prior.ends.length === ring.length &&
        ring.every(({ lat, lng, alt }, i) => prior.ends[i].lat === lat && prior.ends[i].lng === lng &&
          prior.ends[i].alt === (heights?.[i] ?? alt) && (Number.isFinite(heights?.[i] ?? alt) || prior.terrainRevision === terrainRevision))) return prior
    const ends = ring.map(({ lat, lng, alt }, i) => ({ lat, lng, alt: heights?.[i] ?? alt }))
    const points = ends.map(({ lat, lng, alt }) => overlayWorldPoint(this.surface, lat, lng, alt))
    const entry = { ends, scale, exaggeration, terrainRevision,
      points, bounds: new Box3().setFromPoints(points), revision: 0 }
    this.cables.set(ring, entry)
    return entry
  }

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
