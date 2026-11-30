import { useCallback, useEffect, useRef, useState } from 'react'
import { discardTacticalContextHistory, discardTacticalRoundHistory, recordTacticalHistory, replayTacticalHistory, takeTacticalHistoryStep, type TacticalHistoryBucket, type TacticalHistoryDirection } from '../../core/src/tactical-history'
import type { HistoryKey, MapState, MapStateSnapshot } from '../../core/src/tactical-state'

/** Each app provides a scoped state writer; the history rules and toolbar state are shared. */
export default function useTacticalHistory(scopeKey: HistoryKey, update: (fn: (state: MapState) => MapState) => boolean) {
  const buckets = useRef(new Map<HistoryKey, TacticalHistoryBucket>())
  const liveScopeKey = useRef(scopeKey)
  liveScopeKey.current = scopeKey
  const [, refresh] = useState(0)
  useEffect(() => () => {
    const bucket = buckets.current.get(scopeKey)
    if (bucket) bucket.merge = undefined
  }, [scopeKey])

  const record = useCallback((before: MapStateSnapshot, after: MapStateSnapshot, mergeKey?: string) => {
    if (liveScopeKey.current !== scopeKey) return
    const bucket = buckets.current.get(scopeKey) ?? { undo: [], redo: [] }
    if (!recordTacticalHistory(bucket, { before, after }, mergeKey)) return
    buckets.current.set(scopeKey, bucket)
    refresh(version => version + 1)
  }, [scopeKey])

  const step = useCallback((direction: TacticalHistoryDirection) => {
    if (liveScopeKey.current !== scopeKey) return
    const bucket = buckets.current.get(scopeKey)
    const entry = bucket?.[direction].at(-1)
    if (!entry || !update(state => replayTacticalHistory(state, entry, direction))) return
    takeTacticalHistoryStep(bucket, direction)
    refresh(version => version + 1)
  }, [scopeKey, update])
  const undo = useCallback(() => step('undo'), [step])
  const redo = useCallback(() => step('redo'), [step])

  const discardRound = useCallback((contextKey: string, stageId: string, round: number) => {
    discardTacticalRoundHistory(buckets.current, contextKey, stageId, round)
    refresh(version => version + 1)
  }, [])

  const discardImportedHistory = useCallback((contextKey: string, rounds?: Iterable<{ stageId: string; round: number }>) => {
    if (rounds) {
      for (const { stageId, round } of rounds) discardTacticalRoundHistory(buckets.current, contextKey, stageId, round)
    } else {
      discardTacticalContextHistory(buckets.current, contextKey)
    }
    refresh(version => version + 1)
  }, [])

  const current = buckets.current.get(scopeKey)
  return { record, undo, redo, undoCount: current?.undo.length ?? 0, redoCount: current?.redo.length ?? 0, discardRound, discardImportedHistory }
}
