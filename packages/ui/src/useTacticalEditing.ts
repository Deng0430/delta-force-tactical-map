import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { Side } from '../../core/src/tactical-controls'
import { applyTacticalEdit, captureTacticalEditSnapshot, prepareTacticalEdit, replaceTacticalDrawing, type TacticalEdit, type TacticalEditReaders } from '../../core/src/tactical-edits'
import { tacticalHistoryKey } from '../../core/src/tactical-history'
import type { MapState, MapsData } from '../../core/src/tactical-state'
import useTacticalHistory from './useTacticalHistory'

export interface TacticalEditStorage {
  createState(): MapState
  roundOf(state: MapState | undefined): number
  key(stageId: string, round: number): string
  sync(state: MapState, stageId: string): MapState
}

/** The two entries keep their storage adapters; only the active projection may accept an edit. */
export default function useTacticalEditing(
  contextKey: string, stageId: string, view: Side, maps: RefObject<MapsData>,
  setMaps: Dispatch<SetStateAction<MapsData>>, read: TacticalEditReaders, storage: TacticalEditStorage,
) {
  const round = Math.max(1, Math.floor(storage.roundOf(maps.current[contextKey]) || 1))
  const bucketKey = storage.key(stageId, round)
  const scopeKey = tacticalHistoryKey(contextKey, stageId, round, view)
  const liveScope = useRef(scopeKey)
  liveScope.current = scopeKey
  const matchesProjection = useCallback((state: MapState) => {
    const activeKey = state.tacticalBuckets?.activeKey
    return (!activeKey || activeKey === bucketKey) && storage.key(stageId, storage.roundOf(state)) === bucketKey
  }, [bucketKey, stageId, storage])

  const readScopedState = useCallback(() => {
    if (liveScope.current !== scopeKey) return null
    const current = maps.current[contextKey] ?? storage.createState()
    return matchesProjection(current) ? current : null
  }, [contextKey, maps, matchesProjection, scopeKey, storage])

  const updateScopedState = useCallback((fn: (state: MapState) => MapState) => {
    const current = readScopedState()
    if (!current) return false
    const next = fn(current)
    if (next === current) return true
    const synced = storage.sync(next, stageId)
    // Wheel events can arrive before React renders. Keep subsequent gestures
    // reading their immediate predecessor, without overwriting queued host edits.
    maps.current = { ...maps.current, [contextKey]: synced }
    setMaps(previous => {
      const state = previous[contextKey] ?? storage.createState()
      if (!matchesProjection(state)) return previous
      if (state === current) return { ...previous, [contextKey]: synced }
      const updated = fn(state)
      return updated === state ? previous : { ...previous, [contextKey]: storage.sync(updated, stageId) }
    })
    return true
  }, [contextKey, maps, matchesProjection, readScopedState, setMaps, stageId, storage])

  const history = useTacticalHistory(scopeKey, updateScopedState)
  const pushEntry = history.record
  const cloneState = useCallback((state: MapState) => captureTacticalEditSnapshot(state, read), [read])

  const commitTacticalEdit = useCallback((edit: TacticalEdit, mergeKey?: string) => {
    const state = readScopedState()
    if (!state) return
    const entry = prepareTacticalEdit(state, view, edit, read)
    if (entry && updateScopedState(current => current === state ? entry.next : applyTacticalEdit(current, view, edit, read))) {
      pushEntry(entry.before, entry.after, mergeKey)
    }
  }, [pushEntry, read, readScopedState, updateScopedState, view])

  const saveDrawing = useCallback((side: Side, geoJson: string) => {
    if (side === view) updateScopedState(state => replaceTacticalDrawing(state, side, geoJson))
  }, [updateScopedState, view])

  return { ...history, pushEntry, cloneState, commitTacticalEdit, saveDrawing, readScopedState, updateScopedState }
}
