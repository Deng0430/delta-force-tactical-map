import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type * as L from 'leaflet'
import { GroundOverlayPaths, isGroundRegion, isSupportRange, isZiplinePath } from './GroundOverlayPaths'
import type { GroundPath } from './GroundOverlayPaths'

type BoundaryLayer = L.Layer & {
  getLatLngs?: () => unknown; getLatLng?: () => L.LatLng; getRadius?: () => number
  _mRadius?: number; getElement?: () => Element | undefined
  options: L.PathOptions & { measureHeights?: [number | null, number | null] }
}
function worldCircle(layer: BoundaryLayer): layer is BoundaryLayer & Required<Pick<BoundaryLayer,'getLatLng'|'getRadius'>> {
  // Leaflet CircleMarker is a pixel-sized control, not a map distance.
  return isSupportRange(layer) || (layer._mRadius != null && !!layer.getRadius && !!layer.getLatLng)
}
type SurfacePart = Line2 | THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
type Stroke = { path: GroundPath; revision: number; parts: SurfacePart[] }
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
    private readonly paths: GroundOverlayPaths, private readonly polygon: (layer: L.Layer) => boolean = () => false) {
    this.group.name = 'first-person-region-boundaries'; this.group.visible = false; scene.add(this.group)
    map.eachLayer(this.track)
    map.on('layeradd', this.onAdd)
    map.on('layerremove', this.onRemove)
  }

  private track = (value: L.Layer) => {
    const layer = value as BoundaryLayer
    if (layer.getLatLngs || worldCircle(layer)) {
      this.sources.add(layer)
      layer.getElement?.()?.classList.add('three-depth-stroke')
    }
  }
  private onAdd = ({ layer }: L.LayerEvent) => this.track(layer)
  private onRemove = ({ layer }: L.LayerEvent) => {
    this.sources.delete(layer as BoundaryLayer)
    ;(layer as BoundaryLayer).getElement?.()?.classList.remove('three-depth-stroke')
    this.remove(layer as BoundaryLayer)
  }
  private rings(value: unknown): L.LatLng[][] {
    if (!Array.isArray(value) || !value.length) return []
    if (typeof value[0]?.lat === 'number') return [value as L.LatLng[]]
    return value.flatMap(item=>this.rings(item))
  }

  private *groundPaths(layer: BoundaryLayer, closed: boolean): Iterable<GroundPath> {
    if (worldCircle(layer)) {
      const path = this.paths.circle(layer)
      if (path) yield path
    } else if (layer.getLatLngs) {
      const chord = isZiplinePath(layer.options.className) || layer.options.className?.includes('map-measure-line')
      for (const ring of this.rings(layer.getLatLngs())) if (ring.length > 1) {
        yield chord ? this.paths.zipline(ring,layer.options.measureHeights) : this.paths.sample(ring, closed, 1)
      }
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
      const closed = isGroundRegion(options.className) || worldCircle(layer) || this.polygon(layer)
      const fillOnly = options.stroke === false || options.opacity === 0 || options.weight === 0
      if (fillOnly && (!closed || !options.fill || !options.fillOpacity)) { this.remove(layer); continue }
      const style = [options.color, options.weight, options.dashArray, options.opacity, options.className,
        fillOnly, options.fillColor, options.fillOpacity]
      let entry = this.entries.get(layer)
      if (!entry || style.some((value, i) => value !== entry!.style[i])) {
        this.remove(layer)
        entry = { style, strokes: [] }; this.entries.set(layer, entry)
      }
      let index = 0
      for (const path of this.groundPaths(layer, closed)) {
        const previous = entry.strokes[index]
        if (previous?.path !== path || previous.revision !== path.revision) {
          if (previous) this.release(previous)
          const points = path.points
          // Defence lines consist of solid triangles with zero stroke weight.
          // Keep them filled, while still letting the terrain occlude them.
          if (fillOnly) {
            const faces = THREE.ShapeUtils.triangulateShape(points.map(p => new THREE.Vector2(p.x,p.z)),[])
            const geometry = new THREE.BufferGeometry().setFromPoints([...points]).setIndex(faces.flat())
            const mesh = new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({
              color:options.fillColor ?? options.color, opacity:options.fillOpacity, transparent:true,
              side:THREE.DoubleSide, depthTest:true, depthWrite:false, toneMapped:false,
              polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-4,
            }))
            mesh.raycast = () => {}
            this.group.add(mesh)
            entry.strokes[index++] = { path, revision:path.revision, parts:[mesh] }
            continue
          }
          const count = points.length + (closed ? 1 : 0), positions = new Float32Array(count * 3)
          for (let i = 0; i < count; i++) points[i % points.length].toArray(positions, i * 3)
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
          entry.strokes[index] = { path, revision: path.revision, parts: lines }
        }
        index++
      }
      while (entry.strokes.length > index) this.release(entry.strokes.pop()!)
    }
  }

  private release(stroke: Stroke): void {
    for (const part of stroke.parts) { this.group.remove(part); part.material.dispose() }
    stroke.parts[0].geometry.dispose()
  }
  private remove(layer: BoundaryLayer): void {
    this.entries.get(layer)?.strokes.forEach(stroke => this.release(stroke))
    this.entries.delete(layer)
  }
  dispose(): void {
    this.disposed = true
    this.map.off('layeradd', this.onAdd); this.map.off('layerremove', this.onRemove)
    for (const layer of this.sources) layer.getElement?.()?.classList.remove('three-depth-stroke')
    this.entries.forEach((_entry, layer) => this.remove(layer)); this.sources.clear(); this.scene.remove(this.group)
  }
}
