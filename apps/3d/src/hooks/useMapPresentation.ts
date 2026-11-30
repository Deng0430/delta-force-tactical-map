import { useSyncExternalStore } from 'react'
import { resolveMapPresentation, supportsThreeView } from '../config/mapSceneRegistry'

export const MAP_PRESENTATION_KEY = 'deltaforce-map-presentation'
const CHANGE_EVENT = 'deltaforce-map-presentation-change'
function preference(): string {
  const query = new URLSearchParams(location.search).get('view')
  if (query === '3d') return '3d'
  if (query === '2d' || query === 'flat') return '2d'
  try { return localStorage.getItem(MAP_PRESENTATION_KEY) ?? '2d' } catch { return '2d' }
}
function subscribe(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback)
  const onStorage = (event: StorageEvent) => { if (event.key === MAP_PRESENTATION_KEY) callback() }
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(CHANGE_EVENT, callback); window.removeEventListener('storage', onStorage) }
}
export function useMapPresentation(mapId: string) {
  const preferred = useSyncExternalStore(subscribe, preference, () => '2d')
  const supported = supportsThreeView(mapId)
  const mode = resolveMapPresentation(mapId, preferred)
  const setMode = (next: '2d' | '3d') => {
    if (next === '3d' && !supported) return
    const url = new URL(location.href)
    if (url.searchParams.has('view')) { url.searchParams.delete('view'); history.replaceState(history.state, '', url) }
    localStorage.setItem(MAP_PRESENTATION_KEY, next)
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }
  return { mode, supported, setMode }
}
