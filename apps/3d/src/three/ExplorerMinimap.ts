import type { PerspectiveCamera, Vector3 } from 'three'
import type { MapViewProps } from '../components/MapView'
import type { TrenchScene } from './TrenchScene'
import { tacticalBasemapOptions } from '@deltaforce/ui/tactical-map-options'
import { defaultObjectiveState, objectiveStateColor, readStageObjectiveValue } from '../../../2d/src/utils/objectiveStates'

const SIZE = 176, HALF = SIZE / 2, RADIUS_METRES = 120
const INK = '#0e1112', WHITE = '#eaebeb', GREEN = '#01ff84'
// Switching back to 2D destroys the control. Keep this UI choice for this session only.
let lastCollapsed = false

/** North-up, in the existing Leaflet control rail (outside the projected panes).
 * Only draw on the host's demand frames. No extra WebGL context or map instance. */
export class ExplorerMinimap {
  private readonly control = document.createElement('div')
  private readonly toggle = document.createElement('button')
  private readonly icon = document.createElement('i')
  private readonly events = new AbortController()
  private readonly canvas = document.createElement('canvas')
  private readonly ctx = this.canvas.getContext('2d', {alpha:false})
  private readonly tiles = new Map<number, HTMLImageElement>()
  private readonly url: string
  private readonly count: number
  private lastProps?: MapViewProps
  private x = NaN
  private z = NaN
  private heading = NaN
  private aspect = NaN
  private radius = NaN
  private orbit = false

  constructor(host: HTMLElement, private readonly terrain: TrenchScene, config: MapViewProps['config'],
    private readonly invalidate: () => void) {
    const options = tacticalBasemapOptions(config,config.minZoom)
    const zoom = Math.min(options.maxNativeZoom, Math.max(3,options.minNativeZoom))
    this.count = 2 ** zoom
    this.url = options.url.replace('{z}',String(zoom))
    this.canvas.className = 'explorer-minimap'
    this.canvas.width = this.canvas.height = SIZE * 2
    this.canvas.setAttribute('role','img')
    this.canvas.setAttribute('aria-label',config.name + '小地图，北朝上，中心箭头表示位置和朝向')
    this.control.className = 'leaflet-control explorer-minimap-control'
    this.toggle.type = 'button'
    this.toggle.className = 'explorer-minimap-toggle'
    this.icon.setAttribute('aria-hidden','true')
    this.toggle.append(this.icon)
    this.control.append(this.canvas,this.toggle)
    this.setCollapsed(lastCollapsed)

    const { signal } = this.events
    // Keep native touch/keyboard activation, but don't forward a press to the map.
    for (const type of ['pointerdown','mousedown','touchstart','dblclick','contextmenu','wheel']) {
      this.toggle.addEventListener(type,event => event.stopPropagation(),{signal})
    }
    this.toggle.addEventListener('keydown',event => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
    },{signal})
    this.toggle.addEventListener('click',event => {
      event.stopPropagation()
      if (event.detail > 0) this.toggle.blur()
      lastCollapsed = !this.canvas.hidden
      this.setCollapsed(lastCollapsed)
      if (!lastCollapsed) this.invalidate()
    },{signal})
    host.querySelector('.leaflet-top.leaflet-left')?.prepend(this.control)
  }

  private setCollapsed(collapsed: boolean) {
    this.canvas.hidden = collapsed
    this.control.classList.toggle('collapsed',collapsed)
    this.icon.className = collapsed ? 'fa-solid fa-map' : 'fa-solid fa-compress'
    this.toggle.title = collapsed ? '展开小地图' : '收起小地图'
    this.toggle.setAttribute('aria-label',this.toggle.title)
    this.toggle.setAttribute('aria-expanded',String(!collapsed))
    this.lastProps = undefined
    if (collapsed) this.clearTiles()
  }

  private tileLoaded = () => { this.lastProps = undefined; this.invalidate() }

  private basemap(ctx: CanvasRenderingContext2D, span: number) {
    // CRS.Simple: map origin is NW, +X points east, +Z south. The ground
    // ImageBitmap was flipped during texture decode, HTMLImageElement was not.
    const left = -span/2 - this.x, top = -span/2 - this.z
    ctx.fillStyle = '#10181c'
    ctx.fillRect(-HALF,-HALF,SIZE,SIZE)
    const surface = this.terrain.mapSurface
    if (surface) {
      ctx.save()
      if (!surface.flipY) ctx.scale(1,-1)
      ctx.drawImage(surface.image, left, surface.flipY ? top : -top-span, span, span)
      ctx.restore()
    }
    // At overview scale the already resident surface is sharper than the
    // inset. Don't fetch a whole additional zoom level of map tiles.
    const cell = span / this.count
    if (cell < HALF / 2 && surface) return
    const firstCol = Math.max(0,Math.floor((-HALF-left)/cell)), lastCol = Math.min(this.count-1,Math.floor((HALF-left)/cell))
    const firstRow = Math.max(0,Math.floor((-HALF-top)/cell)), lastRow = Math.min(this.count-1,Math.floor((HALF-top)/cell))
    for (const [key,image] of this.tiles) {
      const col = key % this.count, row = Math.floor(key/this.count)
      if (col < firstCol-1 || col > lastCol+1 || row < firstRow-1 || row > lastRow+1) {
        image.onload = null
        this.tiles.delete(key)
      }
    }
    for (let row=firstRow;row<=lastRow;row++) for (let col=firstCol;col<=lastCol;col++) {
      const key = row*this.count+col
      let image = this.tiles.get(key)
      if (!image) {
        image = new Image()
        image.decoding = 'async'
        image.onload = this.tileLoaded
        image.src = this.url.replace('{x}',String(col)).replace('{y}',String(row))
        this.tiles.set(key,image)
      }
      if (image.complete && image.naturalWidth) ctx.drawImage(image,left+col*cell,top+row*cell,cell+.35,cell+.35)
    }
  }

  draw(camera: PerspectiveCamera, props: MapViewProps, target?: Vector3) {
    const ctx = this.ctx
    if (this.canvas.hidden || !ctx) return
    const center = target ?? camera.position
    const radius = target ? Math.min(this.terrain.metersPerMapUnit*160,
      Math.max(RADIUS_METRES, camera.position.distanceTo(target)*.8)) : RADIUS_METRES
    const px = HALF / radius
    // The camera's right vector stays horizontal even in a vertical overhead view.
    const basis = camera.matrixWorld.elements
    const x = center.x*px, z = center.z*px, heading = Math.atan2(basis[2],basis[0])
    if (this.lastProps === props && this.orbit === !!target && Math.abs(this.radius-radius)<.1 &&
        this.aspect === camera.aspect && Math.abs(this.heading-heading)<.001 &&
        Math.abs(x-this.x)<.15 && Math.abs(z-this.z)<.15) return
    this.radius = radius; this.orbit = !!target
    this.lastProps = props; this.x = x; this.z = z; this.heading = heading; this.aspect = camera.aspect
    ctx.setTransform(2,0,0,2,SIZE,SIZE)
    ctx.lineWidth = 1
    const unit = this.terrain.metersPerMapUnit*px
    this.basemap(ctx,unit*256)
    ctx.fillStyle = 'rgba(14,17,18,.18)'
    ctx.fillRect(-HALF,-HALF,SIZE,SIZE)
    ctx.save()
    ctx.rotate(heading)
    const angle = Math.atan(camera.aspect * Math.tan(camera.fov*Math.PI/360))
    ctx.beginPath(); ctx.moveTo(0,0); ctx.arc(0,0,HALF,-Math.PI/2-angle,-Math.PI/2+angle); ctx.closePath()
    ctx.fillStyle = 'rgba(1,255,132,.15)'; ctx.fill()
    ctx.strokeStyle = 'rgba(1,255,132,.65)'; ctx.lineWidth = 1; ctx.stroke()
    ctx.restore()
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.font = 'bold 12px "Segoe UI","Microsoft YaHei",sans-serif'
    const stage = props.modeData ? props.modeData.stages.find(s=>s.id===props.modeStageId) ?? props.modeData.stages[0]
      : props.stages[props.capturedStageIndex]
    if (props.layers.points && stage) for (const point of stage.points) {
      const dx = (point.lng-128)*unit-x, dz = (-point.lat-128)*unit-z
      if (Math.hypot(dx,dz)>HALF-12) continue
      const state = readStageObjectiveValue(props.battleContext.objectiveStates,stage.id,point.name,stage.id) ?? defaultObjectiveState('active')
      const color = objectiveStateColor(state,props.view)
      ctx.fillStyle = INK; ctx.fillRect(dx-10,dz-9,20,18)
      ctx.strokeStyle = color; ctx.strokeRect(dx-10,dz-9,20,18)
      ctx.fillStyle = color; ctx.fillText(point.name.replace(/^据点\s*/,''),dx,dz,18)
    }
    ctx.save()
    ctx.rotate(heading)
    ctx.beginPath(); ctx.moveTo(0,-11); ctx.lineTo(7,8); ctx.lineTo(0,5); ctx.lineTo(-7,8); ctx.closePath()
    ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.stroke()
    ctx.fillStyle = GREEN; ctx.fill(); ctx.restore()
    ctx.fillStyle = INK; ctx.fillRect(-10,-HALF,20,18)
    ctx.fillStyle = WHITE; ctx.fillText('N',0,-HALF+10)
    const metres = [500,250,200,100,50].find(m=>m*px<=45) ?? 50
    const w = metres*px
    ctx.strokeStyle = INK; ctx.lineWidth = 2.5; ctx.font = '600 10px "Segoe UI",sans-serif'
    ctx.strokeText(metres+' m',0,HALF-20)
    ctx.fillStyle = WHITE; ctx.fillText(metres+' m',0,HALF-20)
    ctx.beginPath(); ctx.moveTo(-w/2,HALF-15); ctx.lineTo(-w/2,HALF-11); ctx.lineTo(w/2,HALF-11); ctx.lineTo(w/2,HALF-15)
    ctx.stroke()
    ctx.strokeStyle = WHITE; ctx.lineWidth = 1.5; ctx.stroke()
  }

  private clearTiles() {
    for (const image of this.tiles.values()) image.onload = null
    this.tiles.clear()
  }

  dispose() {
    this.events.abort()
    this.clearTiles()
    this.control.remove()
  }
}
