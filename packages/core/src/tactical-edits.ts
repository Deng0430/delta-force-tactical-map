import type { Side } from './tactical-controls'
import type { BuildingUnit, FieldSupportInstance, MapState, MapStateSnapshot, OperatorConnection, OperatorUnit, TacticalRoute, TeamMarker, VehicleItem } from './tactical-state'
import { samePosition, syncBranchRouteOrigins, type TacticalPosition } from './tactical-route-positions'

type SideLists<T> = Record<Side, T[]>

/** The hosts keep their existing backward-compatible bucket readers. */
export interface TacticalEditReaders {
  vehicles(state: MapState): SideLists<VehicleItem>
  buildings(state: MapState): SideLists<BuildingUnit>
  operators(state: MapState): SideLists<OperatorUnit>
  connections(state: MapState): SideLists<OperatorConnection>
  teams(state: MapState): SideLists<TeamMarker>
  routes(state: MapState): SideLists<TacticalRoute>
  fieldSupports(state: MapState): SideLists<FieldSupportInstance>
}

export type TacticalPieceKind = 'vehicle' | 'operator' | 'team' | 'building'
export type TacticalPositionUpdates = Readonly<Record<string, TacticalPosition>>

/** Snapshot only known positions; an unregistered piece is not at the map origin. */
export function snapshotTacticalPositions(ids: Iterable<string>, source?: Partial<TacticalPositionUpdates>): TacticalPositionUpdates {
  const entries: Array<[string, TacticalPosition]> = []
  for (const uid of ids) {
    const point = source && Object.hasOwn(source, uid) ? source[uid] : undefined
    if (point && Number.isFinite(point[0]) && Number.isFinite(point[1])) entries.push([uid, [point[0], point[1]]])
  }
  return Object.fromEntries(entries)
}

export function offsetTacticalPositions(base: TacticalPositionUpdates | undefined, [lat, lng]: TacticalPosition): TacticalPositionUpdates {
  return Object.fromEntries(Object.entries(base ?? {}).map(([uid, point]) => [uid, [point[0] + lat, point[1] + lng]]))
}

export interface TacticalDrawingChange { before: string; after: string }
export interface TacticalSelectionMove {
  positions: Partial<Record<TacticalPieceKind, TacticalPositionUpdates>>
  drawing?: TacticalDrawingChange
}

export type TacticalEdit =
  | { kind: 'drawing'; drawing: TacticalDrawingChange }
  | { kind: 'move'; selection: TacticalSelectionMove }
  | { kind: 'rotate'; piece: 'vehicle' | 'building'; uid: string; rotation: number }

function movePieces<T extends { uid: string; lat: number | null; lng: number | null }>(
  items: T[], requested: TacticalPositionUpdates | undefined,
) {
  const moved = new Map<string, TacticalPosition>()
  const oldPositions = new Map<string, TacticalPosition>()
  if (!requested) return { items, moved, oldPositions }
  const next = items.map(item => {
    const point = Object.hasOwn(requested, item.uid) ? requested[item.uid] : undefined
    if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || (item.lat === point[0] && item.lng === point[1])) return item
    if (item.lat != null && item.lng != null) oldPositions.set(item.uid, [item.lat, item.lng])
    moved.set(item.uid, [point[0], point[1]])
    return { ...item, lat: point[0], lng: point[1] }
  })
  return { items: moved.size ? next : items, moved, oldPositions }
}

function moveSelection(state: MapState, view: Side, selection: TacticalSelectionMove, read: TacticalEditReaders): MapState {
  const { positions, drawing } = selection
  const vehicles = positions.vehicle ? read.vehicles(state) : undefined
  const buildings = positions.building ? read.buildings(state) : undefined
  const operators = positions.operator ? read.operators(state) : undefined
  const teams = positions.team ? read.teams(state) : undefined
  const vehicleMove = movePieces(vehicles?.[view] ?? [], positions.vehicle)
  const buildingMove = movePieces(buildings?.[view] ?? [], positions.building)
  const operatorMove = movePieces(operators?.[view] ?? [], positions.operator)
  const teamMove = movePieces(teams?.[view] ?? [], positions.team)
  const byKind = { vehicle: vehicleMove.moved, building: buildingMove.moved, operator: operatorMove.moved, team: teamMove.moved }

  let next = drawing ? replaceTacticalDrawing(state, view, drawing.after) : state
  if (!Object.values(byKind).some(moved => moved.size > 0)) return next
  if (vehicles && byKind.vehicle.size) next = { ...next, vehicles: { ...vehicles, [view]: vehicleMove.items } }
  if (buildings && byKind.building.size) next = { ...next, buildings: { ...buildings, [view]: buildingMove.items } }
  if (operators && byKind.operator.size) next = { ...next, operators: { ...operators, [view]: operatorMove.items } }
  if (teams && byKind.team.size) next = { ...next, teams: { ...teams, [view]: teamMove.items } }

  const routes = read.routes(state)
  const changed = routes[view].map(route => {
    let anchored = route
    let start: TacticalPosition | undefined
    const first = route.waypoints[0]
    if (route.anchorMode === 'vehicle') start = byKind.vehicle.get(route.anchorVehicleUid ?? '')
    else if (route.anchorMode === 'building') start = byKind.building.get(route.anchorBuildingUid ?? '')
    else if (route.anchorMode === 'operator') start = byKind.operator.get(route.anchorOperatorUid ?? '')
    else if (route.anchorMode === 'team') start = byKind.team.get(route.teamMarkerUid)
    else if (route.anchorMode === 'free' && first && buildingMove.oldPositions.size) {
      // Legacy building routes were saved as free starts at the original building coordinates.
      const matches = [...buildingMove.oldPositions].filter(([, point]) =>
        Math.abs(first[0] - point[0]) < 1e-6 && Math.abs(first[1] - point[1]) < 1e-6)
      if (matches.length === 1) {
        const uid = matches[0][0]
        anchored = { ...route, anchorMode: 'building', anchorBuildingUid: uid }
        start = byKind.building.get(uid)
      }
    }
    const target = route.target
    const end = target && target.kind !== 'point' ? byKind[target.kind].get(target.uid) : undefined
    let waypoints = route.waypoints
    if (start && !samePosition(first, start)) waypoints = [[...start], ...waypoints.slice(1)]
    if (end && !samePosition(waypoints.at(-1), end)) waypoints = [...waypoints.slice(0, -1), [...end]]
    return waypoints === route.waypoints ? anchored : { ...anchored, waypoints }
  })
  if (changed.some((route, index) => route !== routes[view][index])) {
    next = { ...next, routes: { ...routes, [view]: syncBranchRouteOrigins(changed) } }
  }
  return next
}

export function replaceTacticalDrawing(state: MapState, view: Side, geometry: string): MapState {
  return state.drawings[view] === geometry ? state : { ...state, drawings: { ...state.drawings, [view]: geometry } }
}

export function applyTacticalEdit(state: MapState, view: Side, edit: TacticalEdit, read: TacticalEditReaders): MapState {
  if (edit.kind === 'drawing') return replaceTacticalDrawing(state, view, edit.drawing.after)
  if (edit.kind === 'move') return moveSelection(state, view, edit.selection, read)
  if (!Number.isFinite(edit.rotation)) return state
  const field = edit.piece === 'vehicle' ? 'vehicles' : 'buildings'
  const buckets = read[field](state)
  if (!buckets[view].some(piece => piece.uid === edit.uid && piece.rotation !== edit.rotation)) return state
  return { ...state, [field]: { ...buckets, [view]: buckets[view].map(piece => piece.uid === edit.uid ? { ...piece, rotation: edit.rotation } : piece) } }
}

export function captureTacticalEditSnapshot(state: MapState, read: TacticalEditReaders): MapStateSnapshot {
  return structuredClone({
    drawings: state.drawings, vehicles: read.vehicles(state), buildings: read.buildings(state),
    operators: read.operators(state), connections: read.connections(state), teams: read.teams(state),
    routes: read.routes(state), fieldSupports: read.fieldSupports(state), skillActions: state.skillActions ?? [],
  })
}

export function prepareTacticalEdit(
  state: MapState, view: Side, edit: TacticalEdit, read: TacticalEditReaders,
): { next: MapState; before: MapStateSnapshot; after: MapStateSnapshot } | null {
  const next = applyTacticalEdit(state, view, edit, read)
  const drawing = edit.kind === 'drawing' ? edit.drawing : edit.kind === 'move' ? edit.selection.drawing : undefined
  if (next === state && (!drawing || drawing.before === drawing.after)) return null
  // The renderer's before frame remains authoritative even if it has already saved the after frame.
  const before = captureTacticalEditSnapshot(drawing ? replaceTacticalDrawing(state, view, drawing.before) : state, read)
  const after = captureTacticalEditSnapshot(next, read)
  return { next, before, after }
}
