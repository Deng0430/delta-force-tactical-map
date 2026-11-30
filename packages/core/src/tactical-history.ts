import type { Side } from './tactical-controls'
import type { HistoryEntry, HistoryKey, MapState, MapStateSnapshot, OperatorSkillAction } from './tactical-state'

export interface TacticalHistoryBucket {
  undo: HistoryEntry[]
  redo: HistoryEntry[]
  merge?: { key: string; time: number }
}

export function tacticalHistoryKey(contextKey: string, stageId: string, round: number, view: Side): HistoryKey {
  return JSON.stringify([contextKey, stageId, round, view])
}

export function discardTacticalRoundHistory(
  buckets: Map<HistoryKey, TacticalHistoryBucket>, contextKey: string, stageId: string, round: number,
): void {
  buckets.delete(tacticalHistoryKey(contextKey, stageId, round, 'attack'))
  buckets.delete(tacticalHistoryKey(contextKey, stageId, round, 'defense'))
}

export function discardTacticalContextHistory(buckets: Map<HistoryKey, TacticalHistoryBucket>, contextKey: string): void {
  const prefix = `[${JSON.stringify(contextKey)},`
  for (const key of buckets.keys()) {
    if (key.startsWith(prefix)) buckets.delete(key)
  }
}

const BOUNDED_WHEEL_MERGE_MS = 300
const SIDE_FIELDS = ['vehicles', 'buildings', 'drawings', 'operators', 'connections', 'teams', 'routes', 'fieldSupports'] as const
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

function sameSnapshot(a: MapStateSnapshot, b: MapStateSnapshot): boolean {
  return SIDE_FIELDS.every(key => same(a[key]?.attack, b[key]?.attack) && same(a[key]?.defense, b[key]?.defense))
    && same(a.skillActions, b.skillActions)
}

/** The caller owns the bucket; unrelated stages and views never reach this stack. */
export function recordTacticalHistory(
  bucket: TacticalHistoryBucket, entry: HistoryEntry, mergeKey?: string, now = Date.now(),
): boolean {
  if (sameSnapshot(entry.before, entry.after)) return false
  const last = bucket.undo.at(-1)
  if (mergeKey && last && bucket.merge?.key === mergeKey && now >= bucket.merge.time
      && now - bucket.merge.time <= BOUNDED_WHEEL_MERGE_MS && sameSnapshot(last.after, entry.before)) {
    bucket.undo.pop()
    if (!sameSnapshot(last.before, entry.after)) bucket.undo.push({ before: last.before, after: entry.after })
  } else {
    bucket.undo.push({ before: entry.before, after: entry.after })
  }
  // Intervening commits or replay end the current wheel session.
  bucket.merge = mergeKey ? { key: mergeKey, time: now } : undefined
  bucket.redo = []
  return true
}

export type TacticalHistoryDirection = 'undo' | 'redo'

export function takeTacticalHistoryStep(bucket: TacticalHistoryBucket | undefined, direction: TacticalHistoryDirection) {
  if (!bucket) return undefined
  const entry = bucket[direction].pop()
  if (!entry) return undefined
  bucket[direction === 'undo' ? 'redo' : 'undo'].push(entry)
  bucket.merge = undefined
  return entry
}

function restoreSideBucket<T>(
  current: Record<Side, T>, before: Record<Side, T> | undefined, after: Record<Side, T> | undefined, direction: TacticalHistoryDirection,
): Record<Side, T> {
  if (!before || !after) return current
  const target = direction === 'undo' ? before : after
  const attack = same(before.attack, after.attack) ? current.attack : structuredClone(target.attack)
  const defense = same(before.defense, after.defense) ? current.defense : structuredClone(target.defense)
  return attack === current.attack && defense === current.defense ? current : { attack, defense }
}

function restoreSkillActions(
  current: OperatorSkillAction[], before: OperatorSkillAction[] | undefined, after: OperatorSkillAction[] | undefined,
  direction: TacticalHistoryDirection,
): OperatorSkillAction[] {
  if (!before || !after || same(before, after)) return current
  const [from, to] = direction === 'undo' ? [after, before] : [before, after]
  if (same(current, from)) return structuredClone(to)
  // Skill actions share an array across views. Never replay unrelated records.
  const fromById = new Map(from.map(action => [action.uid, action]))
  const toById = new Map(to.map(action => [action.uid, action]))
  const changed = new Set([...fromById.keys(), ...toById.keys()]
    .filter(uid => !same(fromById.get(uid), toById.get(uid))))
  const result = (current ?? []).flatMap(action => {
    if (!changed.delete(action.uid)) return [action]
    const target = toById.get(action.uid)
    return target ? [structuredClone(target)] : []
  })
  return [...result, ...to.filter(action => changed.has(action.uid)).map(action => structuredClone(action))]
}

/** Replay just the fields and view buckets this edit changed, not the entire saved projection. */
export function replayTacticalHistory(state: MapState, entry: HistoryEntry, direction: TacticalHistoryDirection): MapState {
  const { before, after } = entry
  return {
    ...state,
    vehicles: restoreSideBucket(state.vehicles, before.vehicles, after.vehicles, direction),
    buildings: restoreSideBucket(state.buildings, before.buildings, after.buildings, direction),
    drawings: restoreSideBucket(state.drawings, before.drawings, after.drawings, direction),
    operators: restoreSideBucket(state.operators, before.operators, after.operators, direction),
    connections: restoreSideBucket(state.connections, before.connections, after.connections, direction),
    teams: restoreSideBucket(state.teams, before.teams, after.teams, direction),
    routes: restoreSideBucket(state.routes, before.routes, after.routes, direction),
    fieldSupports: restoreSideBucket(state.fieldSupports, before.fieldSupports, after.fieldSupports, direction),
    skillActions: restoreSkillActions(state.skillActions, before.skillActions, after.skillActions, direction),
  }
}
