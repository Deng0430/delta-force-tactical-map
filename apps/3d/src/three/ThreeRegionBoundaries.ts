import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type * as L from 'leaflet'

type BoundaryLayer = L.Layer & { getLatLngs?: () => unknown; options: L.PathOptions }
const REGION_CLASSES = ['demo-map-activity','demo-map-capture','demo-map-frontline']

/** First-person rendering of the existing 2D regions. The original Leaflet
 * layer owns geometry/style/visibility; these non-interactive strokes only
 * provide terrain depth occlusion that a screen overlay cannot supply. */
export class ThreeRegionBoundaries {
  readonly group = new THREE.Group()
  private readonly entries = new Map<BoundaryLayer,{ signature: string; lines: Line2[] }>()
  private disposed = false

  constructor(private readonly map: L.Map, private readonly scene: THREE.Scene,
    private readonly surface: (lat: number,lng: number) => THREE.Vector3,
    private readonly revision: () => string) {
    this.group.name = 'first-person-region-boundaries'; this.group.visible = false; scene.add(this.group)
  }

  private rings(value: unknown): L.LatLng[][] {
    if (!Array.isArray(value) || !value.length) return []
    if (typeof value[0]?.lat === 'number') return [value as L.LatLng[]]
    return value.flatMap(item=>this.rings(item))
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
      dashed:dash[0]>0, dashSize:Math.max(.5,(dash[0]||1)*.35),gapSize:Math.max(.4,(dash[1]??dash[0]??1)*.35) })
  }

  update(firstPerson: boolean): void {
    this.group.visible = firstPerson
    if (!firstPerson || this.disposed) return
    const desired = new Set<BoundaryLayer>(), revision = this.revision()
    this.map.eachLayer(value=>{
      const layer = value as BoundaryLayer
      if (!layer.getLatLngs || layer.options.stroke === false || !REGION_CLASSES.some(name=>String(layer.options.className ?? '').split(' ').includes(name))) return
      desired.add(layer)
      const rings = this.rings(layer.getLatLngs()), signature = JSON.stringify([revision,layer.options.color,layer.options.weight,layer.options.dashArray,layer.options.opacity,rings])
      const previous = this.entries.get(layer)
      if (previous?.signature === signature) return
      if (previous) this.release(previous.lines)
      const lines: Line2[] = []
      for (const ring of rings) {
        if (ring.length<2) continue
        const points: THREE.Vector3[] = []
        for (let i=0;i<ring.length;i++) {
          const a=ring[i],b=ring[(i+1)%ring.length]
          const steps=Math.max(1,Math.ceil(Math.hypot(a.lat-b.lat,a.lng-b.lng)*4.6875))
          for (let j=0;j<steps;j++) points.push(this.surface(a.lat+(b.lat-a.lat)*j/steps,a.lng+(b.lng-a.lng)*j/steps))
        }
        points.push(points[0].clone())
        const positions=points.flatMap(point=>[point.x,point.y,point.z])
        for (const outline of [true,false]) {
          const geometry=new LineGeometry().setPositions(positions),line=new Line2(geometry,this.material(layer.options,outline))
          line.computeLineDistances()
          line.name=String(layer.options.className)+(outline ? ':outline' : '');line.renderOrder=outline ? 1 : 2
          // No raycast target or UI callbacks: only the original point marker is interactive.
          line.raycast=()=>{}
          this.group.add(line);lines.push(line)
        }
      }
      this.entries.set(layer,{signature,lines})
    })
    for (const [layer,item] of this.entries) if (!desired.has(layer)) { this.release(item.lines);this.entries.delete(layer) }
  }

  private release(lines: Line2[]): void { for (const line of lines) { this.group.remove(line);line.geometry.dispose();line.material.dispose() } }
  dispose(): void { this.disposed=true;this.entries.forEach(item=>this.release(item.lines));this.entries.clear();this.scene.remove(this.group) }
}
