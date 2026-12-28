import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type * as L from 'leaflet'
import { GroundOverlayPaths, isGroundRegion, isSupportRange } from './GroundOverlayPaths'
import type { GroundPath } from './GroundOverlayPaths'

type BoundaryLayer = L.Layer & { getLatLngs?: () => unknown; getLatLng?: () => L.LatLng; getRadius?: () => number; options: L.PathOptions }
type Stroke = { path: GroundPath; revision: number; lines: Line2[] }
type RegionEntry = { style: unknown[]; strokes: Stroke[] }

/** First-person rendering of the existing 2D regions. The original Leaflet
 * layer owns geometry/style/visibility; these non-interactive strokes only
 * provide terrain depth occlusion that a screen overlay cannot supply. */
export class ThreeRegionBoundaries {
  readonly group = new THREE.Group()
  private readonly sources = new Set<BoundaryLayer>()
  private readonly entries = new Map<BoundaryLayer, RegionEntry>()
  private disposed = false

  constructor(private readonly map: L.Map, private readonly scene: THREE.Scene,
    private readonly paths: GroundOverlayPaths) {
    this.group.name = 'first-person-region-boundaries'; this.group.visible = false; scene.add(this.group)
    map.eachLayer(this.track)
    map.on('layeradd', this.onAdd)
    map.on('layerremove', this.onRemove)
  }

  private track = (value: L.Layer) => {
    const layer = value as BoundaryLayer
    if ((layer.getLatLngs && isGroundRegion(layer.options.className)) || isSupportRange(layer)) this.sources.add(layer)
  }
  private onAdd = ({ layer }: L.LayerEvent) => this.track(layer)
  private onRemove = ({ layer }: L.LayerEvent) => {
    this.sources.delete(layer as BoundaryLayer)
    this.remove(layer as BoundaryLayer)
  }
  private rings(value: unknown): L.LatLng[][] {
    if (!Array.isArray(value) || !value.length) return []
    if (typeof value[0]?.lat === 'number') return [value as L.LatLng[]]
    return value.flatMap(item=>this.rings(item))
  }

  private *groundPaths(layer: BoundaryLayer): Iterable<GroundPath> {
    if (isSupportRange(layer)) {
      const path = this.paths.circle(layer)
      if (path) yield path
    } else if (layer.getLatLngs && isGroundRegion(layer.options.className)) {
      for (const ring of this.rings(layer.getLatLngs())) if (ring.length > 1) yield this.paths.sample(ring, true, 1)
    }
  }

  private material(options: L.PathOptions, outline = false): LineMaterial {
    const dash = String(options.dashArray ?? '').split(/[ ,]+/).map(Number)
    // LineBasicMaterial is effectively one pixel in WebGL. Line2 preserves
    // CSS-pixel width through depth/zoom and refreshes resolution per viewport.
    // A narrow dark border adds contrast without glow or drawing through walls.
    const width = THREE.MathUtils.clamp(options.weight ?? 2.5, 2.5, 4)
    return new LineMaterial({ color:outline ? '#101817' : options.color ?? '#f4cf67',
      linewidth:width + (outline ? 2 : 0), worldUnits:false, transparent:true,
      opacity:THREE.MathUtils.clamp(options.opacity ?? .95,0,1) * (outline ? .8 : 1),
      depthTest:true, depthWrite:false, toneMapped:false, fog:true, alphaToCoverage:true,
      polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-4,
      dashed:dash[0]>0, dashSize:Math.max(.5,(dash[0]||1)*.35),gapSize:Math.max(.4,(dash[1]??dash[0]??1)*.35) })
  }

  update(firstPerson: boolean): void {
    this.group.visible = firstPerson
    if (!firstPerson || this.disposed) return
    for (const layer of this.sources) {
      const options = layer.options
      if (options.stroke === false) { this.remove(layer); continue }
      const style = [options.color, options.weight, options.dashArray, options.opacity, options.className]
      let entry = this.entries.get(layer)
      if (!entry || style.some((value, i) => value !== entry!.style[i])) {
        this.remove(layer)
        entry = { style, strokes: [] }; this.entries.set(layer, entry)
      }
      let index = 0
      for (const path of this.groundPaths(layer)) {
        const previous = entry.strokes[index]
        if (previous?.path !== path || previous.revision !== path.revision) {
          if (previous) this.release(previous)
          const points = path.points, positions = new Float32Array((points.length + 1) * 3)
          for (let i = 0; i <= points.length; i++) points[i % points.length].toArray(positions, i * 3)
          const geometry = new LineGeometry().setPositions(positions)
          const lines = [true, false].map(outline => {
            const line = new Line2(geometry, this.material(options, outline))
            line.name = String(options.className) + (outline ? ':outline' : ''); line.renderOrder = outline ? 1 : 2
            // Only the original Leaflet point marker owns interactions.
            line.raycast = () => {}
            this.group.add(line)
            return line
          })
          lines[0].computeLineDistances()
          entry.strokes[index] = { path, revision: path.revision, lines }
        }
        index++
      }
      while (entry.strokes.length > index) this.release(entry.strokes.pop()!)
    }
  }

  private release(stroke: Stroke): void {
    for (const line of stroke.lines) { this.group.remove(line); line.material.dispose() }
    stroke.lines[0].geometry.dispose()
  }
  private remove(layer: BoundaryLayer): void {
    this.entries.get(layer)?.strokes.forEach(stroke => this.release(stroke))
    this.entries.delete(layer)
  }
  dispose(): void {
    this.disposed = true
    this.map.off('layeradd', this.onAdd); this.map.off('layerremove', this.onRemove)
    this.entries.forEach((_entry, layer) => this.remove(layer)); this.sources.clear(); this.scene.remove(this.group)
  }
}
