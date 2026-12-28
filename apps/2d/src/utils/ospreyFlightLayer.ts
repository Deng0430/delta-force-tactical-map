import type * as Leaflet from 'leaflet'
import type { OspreyFlight } from '../config/skyportOsprey'

/** HTML 战术板也会内嵌这个函数；只依赖显式参数，不读取应用状态。 */
export function createOspreyFlightLayer(L: typeof Leaflet, flight: OspreyFlight, iconUrl: string, interactive: boolean) {
  const layer = L.layerGroup()
  const color = '#71dcff'
  const outline = '#092536'
  const line = { interactive: false, dashArray: '9 7', smoothFactor: 0.5, className: 'osprey-flight-path' }
  L.polyline(flight.path, { ...line, weight: 4, color: outline, opacity: 0.8 }).addTo(layer)
  L.polyline(flight.path, { ...line, weight: 2, color }).addTo(layer)

  for (const { position, angle } of flight.arrows) {
    const icon = L.divIcon({
      className: 'osprey-flight-direction', iconSize: [20, 20], iconAnchor: [10, 10],
      html: `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <path transform="rotate(${angle} 10 10)" d="M10 2 17 16 10 13 3 16Z"
          fill="${color}" stroke="${outline}" stroke-width="1.5" stroke-linejoin="round"/>
      </svg>`,
    })
    const options = { icon, rotateWithView: true, interactive: false, keyboard: false, zIndexOffset: -500 }
    L.marker(position, options).addTo(layer)
  }

  const spawn = L.marker(flight.spawn, {
    icon: L.icon({ iconUrl, className: 'osprey-flight-spawn', iconSize: [26, 26], iconAnchor: [13, 13] }),
    alt: '进攻方鱼鹰生成点', interactive, keyboard: interactive, zIndexOffset: 450,
  }).addTo(layer)
  if (interactive) {
    spawn.bindTooltip(`<strong>鱼鹰生成点 · 进攻方</strong><br>固定航线 · ${flight.speedKmh} km/h<br>击毁后 ${flight.respawnSeconds} 秒自动重生`,
      { direction: 'top', offset: [0, -15], opacity: 1, className: 'osprey-flight-tip' })
  }
  return layer
}
