import { normalizeObjectiveName } from './objective-states'
import type { ZiplineEndpointInfo as ZiplineEndpoint } from './map-ziplines'
export type { ZiplineEndpointInfo as ZiplineEndpoint } from './map-ziplines'

export type MapCoordinates = [lat: number, lng: number]

type Result<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): Result<never> => ({ ok: false, error })

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

export function finiteMapNumber(raw: string): number | null {
  const text = raw.trim()
  if (!DECIMAL.test(text)) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/** The line order is the simultaneous-deployment slot order used by the map. */
export function parseDeployPositions(text: string): Result<MapCoordinates[]> {
  const coordinates: MapCoordinates[] = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line) continue
    const cells = line.includes(',') || line.includes('，') ? line.split(/[,，]/) : line.split(/\s+/)
    const lat = finiteMapNumber(cells[0])
    const lng = cells.length === 2 ? finiteMapNumber(cells[1]) : null
    if (lat == null || lng == null) return fail(`第 ${index + 1} 行请输入一组有效的地图坐标（纬坐标，经坐标）。`)
    coordinates.push([lat, lng])
  }
  return { ok: true, value: coordinates }
}

export interface EditableMapProp {
  uid: string
  stageId: string
  name: string
  icon: string
  lat: number
  lng: number
  verification: 'draft' | 'confirmed'
  zipline?: ZiplineEndpoint
}

const isZipline = (prop: EditableMapProp) => prop.name === '滑索' && prop.icon === 'q_hs'

export function ziplinePeers<T extends EditableMapProp>(props: readonly T[], selected: T): T[] {
  return props.filter((prop) => prop.uid !== selected.uid && prop.stageId === selected.stageId && isZipline(prop)
    && (selected.zipline ? prop.zipline?.lineId === selected.zipline.lineId : !prop.zipline && prop.verification === 'draft'))
}

export function bindZipline<T extends EditableMapProp>(
  props: readonly T[],
  selectedUid: string,
  peerUid: string,
  orientation: ZiplineEndpoint['orientation'],
  selectedHeight: string,
  peerHeight: string,
  newLineId: string,
): Result<T[]> {
  const selected = props.find((prop) => prop.uid === selectedUid)
  const peer = props.find((prop) => prop.uid === peerUid)
  if (!selected || !peer || peer.uid === selected.uid || !isZipline(selected) || !isZipline(peer)
      || selected.stageId !== peer.stageId) return fail('请选择同一显示阶段的另一处滑索。')
  if (selected.verification !== 'draft' || peer.verification !== 'draft') return fail('两端均须设为草稿，才能修改绑定。')
  if (selected.zipline) {
    const matches = ziplinePeers(props, selected)
    if (matches.length !== 1 || matches[0].uid !== peer.uid) return fail('这条滑索的原有绑定不完整，请先解除绑定。')
  } else if (peer.zipline) return fail('所选对端已绑定，请先解除原绑定。')
  const sourceElevation = finiteMapNumber(selectedHeight)
  const targetElevation = finiteMapNumber(peerHeight)
  if ((selectedHeight.trim() && sourceElevation == null) || (peerHeight.trim() && targetElevation == null)) return fail('请输入有效的高度（米）。')
  if (orientation === 'vertical' && (sourceElevation == null || targetElevation == null || sourceElevation === targetElevation)) {
    return fail('垂直滑索需要两个不同的有效高度。')
  }
  if (orientation === 'span' && selected.lat === peer.lat && selected.lng === peer.lng) {
    return fail('倾斜滑索的两端不能处于同一地图坐标。')
  }
  const lineId = selected.zipline?.lineId ?? newLineId
  if (!lineId || (!selected.zipline && props.some((prop) => prop.zipline?.lineId === lineId))) return fail('滑索编号重复，请重试。')
  const endpoint = selected.zipline?.endpoint ?? 'green'
  const otherEndpoint = endpoint === 'green' ? 'red' : 'green'
  return { ok: true, value: props.map((prop) => prop.uid === selectedUid
    ? { ...prop, zipline: { lineId, orientation, endpoint, ...(sourceElevation == null ? {} : { elevationMeters: sourceElevation }) } }
    : prop.uid === peerUid
      ? { ...prop, zipline: { lineId, orientation, endpoint: otherEndpoint, ...(targetElevation == null ? {} : { elevationMeters: targetElevation }) } }
      : prop) }
}

export function unbindZipline<T extends EditableMapProp>(props: readonly T[], uid: string): Result<T[]> {
  const selected = props.find((prop) => prop.uid === uid)
  if (!selected?.zipline || !isZipline(selected)) return fail('该滑索没有绑定。')
  const group = [selected, ...ziplinePeers(props, selected)]
  if (group.some((prop) => prop.verification !== 'draft')) return fail('请将关联端点设为草稿后再解除绑定。')
  const ids = new Set(group.map((prop) => prop.uid))
  return { ok: true, value: props.map((prop) => ids.has(prop.uid) ? { ...prop, zipline: undefined } : prop) }
}

export type ZiplinePlacement =
  | { orientation: 'span'; start: MapCoordinates; end: MapCoordinates }
  | { orientation: 'vertical'; anchor: MapCoordinates; lower: number; upper: number }

/** Both endpoints are committed together under a single stable link. */
export function createZipline(placement: ZiplinePlacement, stageId: string, lineId: string, ids: [string, string]): Result<EditableMapProp[]> {
  const vertical = placement.orientation === 'vertical'
  const positions = vertical ? [placement.anchor, placement.anchor] : [placement.start, placement.end]
  if (!positions.every((point) => point.every(Number.isFinite)) || !ids[0] || !ids[1] || ids[0] === ids[1]) {
    return fail('滑索坐标或端点编号无效。')
  }
  if (vertical && (!Number.isFinite(placement.lower) || !Number.isFinite(placement.upper) || placement.upper <= placement.lower)) {
    return fail('顶部高度须大于底部高度。')
  }
  return bindZipline(positions.map(([lat, lng], i) => ({
    uid: ids[i], stageId, name: '滑索', icon: 'q_hs', lat, lng, verification: 'draft' as const,
  })), ids[0], ids[1], placement.orientation, vertical ? String(placement.lower) : '', vertical ? String(placement.upper) : '', lineId)
}

/** Returns only an unambiguous, same-stage pair, even for legacy imported data. */
export function pairedZipline<T extends EditableMapProp>(props: readonly T[], selected: T): T | undefined {
  if (!selected.zipline) return
  const peers = ziplinePeers(props, selected)
  return peers.length === 1 && peers[0].zipline?.orientation === selected.zipline.orientation
    && peers[0].zipline.endpoint !== selected.zipline.endpoint ? peers[0] : undefined
}

export function moveEditorMapProp<T extends EditableMapProp>(props: T[], uid: string, [lat, lng]: MapCoordinates): T[] {
  const selected = props.find((prop) => prop.uid === uid && prop.verification === 'draft')
  if (!selected || !Number.isFinite(lat) || !Number.isFinite(lng) || (selected.lat === lat && selected.lng === lng)) return props
  const peer = selected.zipline?.orientation === 'vertical' ? pairedZipline(props, selected) : undefined
  if (peer?.verification === 'confirmed') return props
  return props.map((prop) => prop === selected ? { ...prop, lat, lng } : prop === peer
    ? { ...prop, lat: lat + (prop.lat - selected.lat), lng: lng + (prop.lng - selected.lng) }
    : prop)
}

export function removableMapPropIds<T extends EditableMapProp>(props: T[], selected: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>()
  for (const prop of props) {
    if (!selected.has(prop.uid) || prop.verification !== 'draft') continue
    const peer = pairedZipline(props, prop)
    if (peer?.verification === 'confirmed') continue
    ids.add(prop.uid)
    if (peer) ids.add(peer.uid)
  }
  return ids
}

export type RefreshTriggerKind = 'tickets' | 'match-time' | 'objective-countdown' | 'objective-captured' | 'map-event'

export interface RefreshRuleFields {
  objective: string
  side: 'attack' | 'defense'
  action: 'refresh' | 'disable'
  trigger: { type: RefreshTriggerKind; value: number | string }
  quantity: number
  note: string
}

export interface RefreshRuleDraft extends Omit<RefreshRuleFields, 'trigger' | 'quantity'> {
  trigger: { type: RefreshTriggerKind; value: string }
  quantity: string
}

export interface RefreshStageTarget {
  id: string
  points: readonly string[]
}

function targetStages(objective: string, stages: readonly RefreshStageTarget[], allowGroup: boolean): string[] {
  const normalized = normalizeObjectiveName(objective)
  return stages.filter((stage) => stage.points.some((point) => {
    const name = normalizeObjectiveName(point)
    return name === normalized || (allowGroup && /^[A-Z]$/.test(normalized)
      && name.startsWith(normalized) && /^\d/.test(name.slice(1)))
  })).map((stage) => stage.id)
}

/**
 * Author using only the existing runtime schema. Previously stored values are
 * not reinterpreted when editing unrelated fields, even if legacy text is ambiguous.
 */
export function compileRefreshRule(
  draft: RefreshRuleDraft,
  stages: readonly RefreshStageTarget[],
  original?: RefreshRuleFields,
): Result<RefreshRuleFields> {
  const quantityUnchanged = original && String(original.quantity) === draft.quantity
  const quantity = quantityUnchanged ? original.quantity : finiteMapNumber(draft.quantity)
  if (quantity == null || (!quantityUnchanged && (!Number.isSafeInteger(quantity) || quantity < 1))) return fail('数量须为正整数。')

  const objective = original && original.objective === draft.objective ? original.objective : draft.objective.trim().toUpperCase() || '?'
  const scopeChanged = !original || objective !== original.objective
  const raw = draft.trigger.value.trim()
  const triggerChanged = !original || original.trigger.type !== draft.trigger.type || String(original.trigger.value) !== draft.trigger.value
  const phase = stages.some((stage) => stage.id.toUpperCase() === objective)
  const global = objective === '?'
  if (scopeChanged && !global && !phase && targetStages(objective, stages, true).length !== 1) {
    return fail('请选择唯一的适用据点或具体阶段；“?”表示全局规则。')
  }
  if (draft.trigger.type === 'objective-countdown' && (scopeChanged || triggerChanged)
      && (global || phase || targetStages(objective, stages, false).length !== 1)) {
    return fail('据点倒计时要指定唯一的实际据点，不能仅填阶段或重名据点。')
  }
  if (draft.trigger.type === 'tickets' && draft.side === 'defense' && (triggerChanged || original?.side !== draft.side)) {
    return fail('防守方不使用兵力阈值，请选择其他条件。')
  }
  if (draft.trigger.type === 'objective-captured' && (scopeChanged || triggerChanged)) {
    const possible = targetStages(raw, stages, false)
    const scope = phase ? stages.find((stage) => stage.id.toUpperCase() === objective)?.id : targetStages(objective, stages, true)[0]
    if (possible.length === 0 || (possible.length !== 1 && !possible.includes(scope ?? ''))) {
      return fail('请输入可在地图数据中唯一识别的占领据点。')
    }
  }

  let trigger: RefreshRuleFields['trigger'] = original?.trigger ?? { type: draft.trigger.type, value: raw }
  if (triggerChanged) {
    if (!raw) return fail('请填写触发条件的值。')
    let value: string | number = raw
    if (draft.trigger.type === 'tickets' || draft.trigger.type === 'objective-countdown') {
      const amount = finiteMapNumber(raw)
      if (amount == null || !Number.isSafeInteger(amount) || amount < 0) return fail('兵力及倒计时需要非负整数。')
      value = amount
    } else if (draft.trigger.type === 'match-time') {
      if (!/^\d+(?::[0-5]\d){0,2}$/.test(raw)
          || !Number.isSafeInteger(raw.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0))) {
        return fail('比赛时间请输入秒数、分:秒或时:分:秒。')
      }
    } else if (draft.trigger.type === 'map-event' && /^(?:兵力\s*)?\d+\s*兵力$/.test(raw)) {
      return fail('该条件会被旧格式识别为兵力，请选择“进攻方兵力”。')
    }
    trigger = { type: draft.trigger.type, value }
  }
  return { ok: true, value: { objective, side: draft.side, action: draft.action, trigger, quantity, note: draft.note.trim() } }
}
