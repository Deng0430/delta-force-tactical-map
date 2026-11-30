import type { MapState, TacticalBucket, TacticalBucketStore } from './tactical-state'

export type TacticalRoundAction =
  | { kind: 'select'; round: number }
  | { kind: 'new' | 'copy' | 'delete' }

/** Use the host's existing snapshot, normalization and restore operations. */
export interface TacticalRoundStorage {
  roundOf(state: MapState): number
  key(stageId: string, round: number): string
  snapshot(state: MapState, stageId: string, round: number): TacticalBucket
  apply(state: MapState, bucket: TacticalBucket): MapState
  create(state: MapState, stageId: string, round: number, copy?: boolean): MapState
}

export function listTacticalRounds(store: TacticalBucketStore | undefined, fallback: number, stageId?: string): number[] {
  const rounds = Array.from(new Set(Object.values(store?.buckets ?? {})
    .filter(bucket => stageId === undefined || bucket.stageId === stageId)
    .map(bucket => bucket.round))).sort((a, b) => a - b)
  return rounds.length ? rounds : [fallback]
}

/** Select, create, copy or remove within the currently active stage only. */
export function applyTacticalRoundAction(
  state: MapState, stageId: string, action: TacticalRoundAction, storage: TacticalRoundStorage,
): MapState {
  const round = storage.roundOf(state)
  const current = storage.snapshot(state, stageId, round)
  const buckets = { ...state.tacticalBuckets?.buckets }
  const useBucket = (target: TacticalBucket) =>
    storage.apply({ ...state, tacticalBuckets: { activeKey: target.key, buckets } }, target)

  if (action.kind === 'delete') {
    delete buckets[current.key]
    const replacement = Object.values(buckets).filter(bucket => bucket.stageId === stageId)
      .sort((a, b) => a.round - b.round)[0]
    // Always allow editing the last remaining round in a stage.
    return replacement ? useBucket(replacement) : state
  }

  buckets[current.key] = current
  const targetRound = action.kind === 'select' ? action.round
    : action.kind === 'copy' ? Math.max(round, ...listTacticalRounds({ activeKey: current.key, buckets }, round, stageId)) + 1
    : round + 1
  const existing = buckets[storage.key(stageId, targetRound)]
  if (existing) return useBucket(existing)
  return storage.create({ ...state, tacticalBuckets: { activeKey: current.key, buckets } }, stageId, targetRound, action.kind === 'copy')
}
