import type { GameDataPlatform } from './contracts'
import type { Side } from './tactical-controls'
import type { MapState, TacticalBucket, TacticalObjectiveState, WargameState } from './tactical-state'
import { tacticalBucketKey, type TacticalStorage } from './tactical-storage'

export type NativeBoardScope = 'all' | 'stage' | 'current'
export interface NativeBoardContext {
  gameDataPlatform: GameDataPlatform
  modeId: string
  mapId: string
}
export interface NativeBoardTarget {
  mapName: string
  modeName: string
  stageIds: readonly string[]
}
type NativeBoardStorage = Pick<TacticalStorage, 'createEmptyMapState' | 'wargameOf' | 'snapshotTacticalBucket' | 'normalizeTacticalBucket' | 'applyTacticalBucket'>
type StageNotes = Pick<WargameState, 'stageNotes' | 'noteImages'>
type MatchState = Pick<WargameState, 'battleContext' | 'usedVehicleRefreshRuleIds'>

const FORMAT = 'deltaforce-native-tactical-board'
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const atPosition = (value: unknown) => Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])
const hasPosition = (item: Record<string, unknown>) => Number.isFinite(item.lat) && Number.isFinite(item.lng)

function pickStageNotes(value: unknown, stages?: ReadonlySet<string>): StageNotes {
  if (!isRecord(value)) return { stageNotes: {}, noteImages: {} }
  const notes = isRecord(value.stageNotes) ? value.stageNotes : {}
  const stageNotes = Object.fromEntries(Object.entries(notes)
    .filter((entry): entry is [string, string] => (!stages || stages.has(entry[0])) && typeof entry[1] === 'string'))
  if ((!stages || stages.has('S1')) && !Object.keys(notes).length && nonblank(value.notesMarkdown)) {
    stageNotes.S1 = value.notesMarkdown
  }
  const images = isRecord(value.noteImages) ? value.noteImages : {}
  const noteImages = new Map<string, string>()
  for (const note of Object.values(stageNotes)) {
    for (const [, id] of note.matchAll(/note-image:([\w-]+)/g)) {
      const data = images[id]
      if (Object.hasOwn(images, id) && typeof data === 'string' && data.startsWith('data:image/')) noteImages.set(id, data)
    }
  }
  return { stageNotes, noteImages: Object.fromEntries(noteImages) }
}

function readMatchState(value: unknown): MatchState | undefined {
  if (!isRecord(value) || !isRecord(value.battleContext)) return undefined
  const match = value.battleContext
  const tickets = isRecord(match.tickets) ? match.tickets : {}
  const used = isRecord(value.usedVehicleRefreshRuleIds) ? value.usedVehicleRefreshRuleIds : {}
  const seconds = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : null
  const strings = (items: unknown) => Array.isArray(items) ? items.filter(nonblank) : []
  const owner = (side: unknown) => side === 'attack' || side === 'defense' ? side : null
  const rawStates = isRecord(match.objectiveStates) ? Object.entries(match.objectiveStates) : strings(match.capturedObjectives)
    .map(name => [name, { owner: 'attack', capturingSide: null, progress: 100 }] as const)
  const objectiveStates = Object.fromEntries(rawStates.flatMap(([key, state]) => isRecord(state)
    ? [[key, {
      owner: owner(state.owner) ?? 'neutral', capturingSide: owner(state.capturingSide),
      progress: Math.min(100, seconds(state.progress) ?? 0),
    } satisfies TacticalObjectiveState] as const] : []))
  const countdowns = isRecord(match.objectiveCountdowns) ? Object.entries(match.objectiveCountdowns) : []
  return {
    battleContext: {
      tickets: { attack: seconds(tickets.attack), defense: null }, matchTimeSeconds: seconds(match.matchTimeSeconds),
      objectiveStates, objectiveCountdowns: Object.fromEntries(countdowns.map(([key, n]) => [key, seconds(n)])),
      mapEvents: strings(match.mapEvents),
    },
    usedVehicleRefreshRuleIds: { attack: strings(used.attack), defense: strings(used.defense) },
  }
}

/** Always include the current projection, even before the next local storage write. */
export function exportNativeTacticalBoard(
  state: MapState, source: NativeBoardContext & { mapName: string; stageId: string; view: Side; scope: NativeBoardScope },
  storage: NativeBoardStorage,
): { filename: string; content: string } {
  const { gameDataPlatform, modeId, mapId, view, scope, stageId, mapName } = source
  const wargame = storage.wargameOf(state)
  const current = storage.snapshotTacticalBucket(state, stageId, wargame.round)
  const all = { ...state.tacticalBuckets?.buckets, [current.key]: current }
  const buckets = scope === 'all' ? all : scope === 'stage'
    ? Object.fromEntries(Object.entries(all).filter(([, bucket]) => bucket.stageId === stageId))
    : { [current.key]: current }
  const notes = pickStageNotes(wargame, scope === 'all' ? undefined : new Set([stageId]))
  const matchState = scope === 'all' ? readMatchState(wargame) : undefined
  const seed = storage.createEmptyMapState()
  const content = JSON.stringify({
    format: FORMAT, version: 2, scope, exportedAt: new Date().toISOString(), gameDataPlatform, modeId, mapId, view,
    mapState: {
      ...seed, wargame: { ...seed.wargame, ...notes, ...matchState },
      tacticalBuckets: { activeKey: current.key, buckets },
    },
  })
  const suffix = scope === 'current' ? `${stageId}-R${current.round}` : scope === 'stage' ? `${stageId}-all` : 'all'
  return { filename: `原生战术包_${mapName}_${view === 'attack' ? '攻方' : '守方'}_${suffix}.dfboard`, content }
}

function validDrawing(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  try {
    const collection: unknown = JSON.parse(raw)
    return isRecord(collection) && collection.type === 'FeatureCollection'
      && Array.isArray(collection.features)
      && collection.features.every(draw => isRecord(draw) && draw.type === 'Feature' && validDrawingGeometry(draw.geometry)
        && (draw.properties == null || isRecord(draw.properties)))
  } catch { return false }
}

function validDrawingGeometry(geometry: unknown): boolean {
  if (!isRecord(geometry)) return false
  const listOf = (list: unknown, test: (value: unknown) => boolean) => Array.isArray(list) && list.length > 0 && list.every(test)
  const positions = (value: unknown) => listOf(value, atPosition)
  const lines = (value: unknown) => listOf(value, positions)
  const coordinates = geometry.coordinates
  if (geometry.type === 'Point') return atPosition(coordinates)
  if (geometry.type === 'LineString' || geometry.type === 'MultiPoint') return positions(coordinates)
  if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString') return lines(coordinates)
  if (geometry.type === 'MultiPolygon') return listOf(coordinates, lines)
  return false
}

const LIST_CHECKS: Record<string, (item: Record<string, unknown>) => boolean> = {
  vehicles: (v) => nonblank(v.uid) && nonblank(v.name) && hasPosition(v),
  buildings: (unit) => nonblank(unit.uid) && hasPosition(unit),
  operators: (unit) => nonblank(unit.uid) && ((unit.lat === null && unit.lng === null) || hasPosition(unit)),
  connections: (link) => nonblank(link.id),
  teams: (unit) => nonblank(unit.uid) && hasPosition(unit),
  routes: (route) => nonblank(route.uid)
    && Array.isArray(route.waypoints) && route.waypoints.length >= 2 && route.waypoints.every(atPosition),
  fieldSupports: (item) => nonblank(item.uid) && hasPosition(item),
}

function validTacticalFrame(value: Record<string, unknown>, legacy: boolean): boolean {
  const draw = value.drawings
  if (!isRecord(draw) || !validDrawing(draw.attack) || !validDrawing(draw.defense)) return false
  if (!legacy && !isRecord(value.vehicles)) return false
  for (const [key, check] of Object.entries(LIST_CHECKS)) {
    const list = value[key]
    if (list === undefined) continue // older native bundles did not have every tactical feature
    const validList = (items: unknown) => Array.isArray(items) && items.every(item => isRecord(item) && check(item))
    if (key === 'vehicles' && legacy && Array.isArray(list)) {
      if (!validList(list)) return false
    } else if (!isRecord(list) || !validList(list.attack) || !validList(list.defense)) return false
  }
  return value.skillActions === undefined || (Array.isArray(value.skillActions)
    && value.skillActions.every(item => isRecord(item) && nonblank(item.uid)))
}

interface NativeBoardImport {
  context: NativeBoardContext
  view: Side
  target: NativeBoardTarget
  scope: NativeBoardScope
  activeBucket: TacticalBucket
  buckets: Record<string, TacticalBucket>
  stageIndex: number
  notes: StageNotes
  matchState?: MatchState
}
type NativeBoardReadResult = { ok: true; board: NativeBoardImport } | { ok: false; message: string }
const fail = (message: string): NativeBoardReadResult => ({ ok: false, message })

/** Validate and filter before the host asks to replace anything. */
export function prepareNativeTacticalImport(
  text: string,
  fallback: Pick<NativeBoardContext, 'gameDataPlatform' | 'modeId'>,
  resolveTarget: (context: NativeBoardContext) => NativeBoardTarget | undefined,
  storage: NativeBoardStorage,
): NativeBoardReadResult {
  let input: unknown
  try { input = JSON.parse(text) } catch { return fail('无法读取原生战术包：文件不是有效的 JSON。') }
  if (!isRecord(input) || input.format !== FORMAT || (input.version !== 1 && input.version !== 2)
      || !nonblank(input.mapId) || !isRecord(input.mapState)) {
    return fail('无法导入：文件不是受支持的原生战术包。')
  }
  const legacy = input.version === 1
  const scope = legacy && input.scope === undefined ? 'all' : input.scope
  if (scope !== 'all' && scope !== 'stage' && scope !== 'current') return fail('无法导入：战术包未指定有效的导入范围。')
  const gameDataPlatform = legacy ? fallback.gameDataPlatform : input.gameDataPlatform
  const modeId = legacy ? fallback.modeId : input.modeId
  if ((gameDataPlatform !== 'pc' && gameDataPlatform !== 'mobile') || !nonblank(modeId)) {
    return fail('无法导入：战术包没有有效的数据端或模式。')
  }
  const context = { gameDataPlatform, modeId, mapId: input.mapId } satisfies NativeBoardContext
  const target = resolveTarget(context)
  if (!target) return fail('无法导入：此应用没有战术包指定的地图或模式。')
  const stageIds = target.stageIds.length ? target.stageIds : ['S1']
  const knownStages = new Set(stageIds)
  const mapState = input.mapState
  const store = mapState.tacticalBuckets
  if (store !== undefined && (!isRecord(store) || !isRecord(store.buckets))) {
    return fail('无法导入：战术包的阶段／回合数据无效。')
  }
  const index = new Map<string, { raw: Record<string, unknown>; stageId: string }>()
  if (isRecord(store) && isRecord(store.buckets)) {
    for (const raw of Object.values(store.buckets)) {
      if (!isRecord(raw) || !nonblank(raw.stageId) || typeof raw.round !== 'number'
        || !Number.isSafeInteger(raw.round) || raw.round < 1) {
        return fail('无法导入：战术包包含无效的阶段或回合编号。')
      }
      const key = tacticalBucketKey(raw.stageId, raw.round)
      if (index.has(key)) return fail('无法导入：战术包包含重复的阶段／回合。')
      index.set(key, { raw, stageId: raw.stageId })
    }
  }
  // A v1 full-board snapshot may have no archive at all; assign it to the first stage.
  if (!index.size && legacy && scope === 'all' && store === undefined) {
    const rawRound = isRecord(mapState.wargame) ? mapState.wargame.round : undefined
    const round = typeof rawRound === 'number' && Number.isSafeInteger(rawRound) && rawRound > 0 ? rawRound : 1
    const stageId = stageIds[0]
    index.set(tacticalBucketKey(stageId, round), { stageId, raw: { ...mapState, stageId, round } })
  }
  const activeKey = isRecord(store) && typeof store.activeKey === 'string' ? store.activeKey : ''
  let active = index.get(activeKey)
  if (!active && legacy && scope === 'all') active = [...index.values()].find(entry => knownStages.has(entry.stageId))
  if (!active) return fail('无法导入：战术包没有可定位的当前阶段／回合。')
  const stageIndex = stageIds.indexOf(active.stageId)
  if (stageIndex < 0) return fail(`无法导入：目标地图在该模式和数据端没有阶段 ${active.stageId}。`)

  const selected: [string, TacticalBucket][] = []
  let activeBucket: TacticalBucket | undefined
  for (const item of index.values()) {
    if (scope === 'current' && item !== active) continue
    if (scope === 'stage' && item.stageId !== active.stageId) continue
    if (!validTacticalFrame(item.raw, legacy)) return fail(`无法导入：${item.stageId} 的战术内容格式无效。`)
    const bucket = storage.normalizeTacticalBucket(item.raw)
    if (!bucket) return fail('无法导入：战术包无法还原。')
    selected.push([bucket.key, bucket])
    if (item === active) activeBucket = bucket
  }
  if (!activeBucket) return fail('无法导入：当前回合不在指定范围内。')
  return { ok: true, board: {
    context, target, scope, view: input.view === 'defense' ? 'defense' : 'attack',
    stageIndex, activeBucket, buckets: Object.fromEntries(selected),
    notes: pickStageNotes(mapState.wargame, scope === 'all' ? undefined : new Set([activeBucket.stageId])),
    matchState: scope === 'all' ? readMatchState(mapState.wargame) : undefined,
  } }
}

function mergeStageNotes(local: StageNotes, incoming: StageNotes, scope: NativeBoardScope): StageNotes {
  const notes = Object.entries(incoming.stageNotes)
    .filter(([stageId]) => scope !== 'current' || !Object.hasOwn(local.stageNotes, stageId))
  if (!notes.length) return local
  const noteImages = new Map(Object.entries(local.noteImages))
  const renamed = new Map<string, string>()
  const incomingStages = notes.map(([stage, markdown]) => [stage, markdown.replace(/note-image:([\w-]+)/g, (ref, id: string) => {
    const data = incoming.noteImages[id]
    if (!Object.hasOwn(incoming.noteImages, id)) return ref
    let target = renamed.get(id) ?? id
    if (!renamed.has(id)) {
      let n = 1
      while (noteImages.has(target) && noteImages.get(target) !== data) target = `${id}-dfboard-${n++}`
      renamed.set(id, target)
      noteImages.set(target, data)
    }
    return `note-image:${target}`
  })] as const)
  return { stageNotes: { ...local.stageNotes, ...Object.fromEntries(incomingStages) }, noteImages: Object.fromEntries(noteImages) }
}

/** Scope is applied by canonical stage×round key; unlisted rounds are not deleted by a partial import. */
export function applyNativeTacticalImport(existing: MapState | undefined, board: NativeBoardImport, storage: NativeBoardStorage): MapState {
  const base = (board.scope === 'all' ? undefined : existing) ?? storage.createEmptyMapState()
  const wargame = storage.wargameOf(base)
  const notes = mergeStageNotes(wargame, board.notes, board.scope)
  return storage.applyTacticalBucket({
    ...base, wargame: { ...wargame, ...notes, ...board.matchState },
    tacticalBuckets: { activeKey: board.activeBucket.key, buckets: { ...base.tacticalBuckets?.buckets, ...board.buckets } },
  }, board.activeBucket)
}
