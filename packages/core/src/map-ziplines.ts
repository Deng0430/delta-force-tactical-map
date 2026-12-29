export interface ZiplineEndpointInfo {
  lineId: string
  orientation: 'vertical' | 'span'
  endpoint: 'green' | 'red'
  /** Absolute world Z in metres, including negative elevations. Optional for inclined lines. */
  elevationMeters?: number
}

export const ZIPLINE_VERTICAL_BADGE_HTML = '<span class="prop-zipline-vertical" aria-hidden="true">⊥</span>'

export function normalizeZiplineEndpoint(value: unknown): ZiplineEndpointInfo | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Partial<ZiplineEndpointInfo>
  if (typeof item.lineId !== 'string' || !item.lineId.trim()
    || !['vertical', 'span'].includes(item.orientation ?? '')
    || !['green', 'red'].includes(item.endpoint ?? '')) return undefined
  const elevation = item.elevationMeters
  if (elevation === undefined ? item.orientation === 'vertical' : typeof elevation !== 'number' || !Number.isFinite(elevation)) return undefined
  return {
    lineId: item.lineId,
    orientation: item.orientation!,
    endpoint: item.endpoint!,
    ...(elevation === undefined ? {} : { elevationMeters: elevation }),
  }
}

interface ZiplineProp {
  name: string
  icon: string
  lat: number
  lng: number
  stage?: string
  stageId?: string
  zipline?: ZiplineEndpointInfo
}

/** Self-contained so exported tactical HTML uses the same pairing and collapse rules.
 * The legacy boolean controls 2D vertical collapse; 3D exposes both anchors. */
export function buildMapPropZiplineDisplay<T extends ZiplineProp>(props: T[], view: '2d' | '3d' | boolean = '2d') {
  type Coordinate = [number, number, number?]
  const spatial = view === '3d'
  const groups = new Map<string, T[]>()
  const hidden = new Set<T>()
  const connections: { id: string; latlngs: Coordinate[] }[] = []
  const endpoints: T[] = []
  const midpoints: { id: string; prop: T; anchors?: Coordinate[] }[] = []
  const position = (prop: T): Coordinate => {
    const height = prop.zipline?.elevationMeters
    return spatial && Number.isFinite(height) ? [prop.lat, prop.lng, height] : [prop.lat, prop.lng]
  }
  for (const prop of props) {
    if (prop.name !== '滑索' || prop.icon !== 'q_hs' || !prop.zipline) continue
    const key = JSON.stringify([prop.stageId ?? prop.stage ?? '', prop.zipline.lineId])
    const group = groups.get(key) ?? []
    group.push(prop)
    groups.set(key, group)
  }
  for (const [id, group] of groups) {
    const vertical = group.every((prop) => prop.zipline!.orientation === 'vertical')
    if (vertical && !spatial) {
      if (view !== false && group.length === 2 && group[0].zipline!.endpoint !== group[1].zipline!.endpoint) {
        const lower = group.reduce((a, b) => (a.zipline!.elevationMeters ?? Infinity) <= (b.zipline!.elevationMeters ?? Infinity) ? a : b)
        group.forEach((prop) => { if (prop !== lower) hidden.add(prop) })
      }
      continue
    }
    if (!vertical && !group.every((prop) => prop.zipline!.orientation === 'span')) continue
    const green = group.filter((prop) => prop.zipline!.endpoint === 'green')
    const red = group.filter((prop) => prop.zipline!.endpoint === 'red')
    if (green.length !== 1 || red.length !== 1) continue
    const a = green[0], b = red[0]
    if (!vertical && a.lat === b.lat && a.lng === b.lng) continue
    const latlngs = [position(a), position(b)]
    const za = latlngs[0][2], zb = latlngs[1][2]
    if (vertical && (za == null || zb == null || za === zb)) continue
    connections.push({ id, latlngs })
    endpoints.push(a, b)
    hidden.add(a)
    hidden.add(b)
    const prop = { ...a, lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 }
    if (spatial) {
      prop.zipline = { ...a.zipline!, elevationMeters: za != null && zb != null ? (za + zb) / 2 : undefined }
      midpoints.push({ id, prop, anchors: latlngs })
    } else midpoints.push({ id, prop })
  }
  return { markers: props.filter((prop) => !hidden.has(prop)), connections, endpoints, midpoints }
}

/** Keep endpoint positions editable, but use small visual anchors rather than duplicate icons. */
export function ziplineEndpointHtml(end: 'green' | 'red', _color: string): string {
  return `<span class="prop-zipline-endpoint${end === 'red' ? ' end' : ''}" aria-hidden="true"></span>`
}

export function mapPropZiplineLabel({ name, zipline }: ZiplineProp): string {
  if (!zipline) return name
  return zipline.orientation === 'vertical' ? '垂直滑索' : `倾斜滑索 · ${zipline.endpoint === 'green' ? 'A 端' : 'B 端'}`
}
