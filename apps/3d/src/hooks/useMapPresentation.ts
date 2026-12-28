import { useCallback, useSyncExternalStore } from 'react'
import { resolveMapPresentation, supportsThreeView } from '../config/mapSceneRegistry'
import { THREE_FAILURE_KEY } from '../three/GraphicsDiagnostics'

export const MAP_PRESENTATION_KEY = 'deltaforce-map-presentation'
const CHANGE_EVENT = 'deltaforce-map-presentation-change'
let startupFailure=false
let memoryPreference:string|undefined
try{startupFailure=Boolean(localStorage.getItem(THREE_FAILURE_KEY))}catch{/* Safe 2D remains available. */}
function preference(): string {
  if(startupFailure)return '2d'
  const query = new URLSearchParams(location.search).get('view')
  if (query === '3d') return '3d'
  if (query === '2d' || query === 'flat') return '2d'
  if(memoryPreference)return memoryPreference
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
  const setMode = useCallback((next: '2d' | '3d') => {
    if (next === '3d' && !supported) return
    if(next==='3d'){startupFailure=false;try{localStorage.removeItem(THREE_FAILURE_KEY)}catch{/* Manual retry is still allowed. */}}
    const url = new URL(location.href)
    if (url.searchParams.has('view')) { url.searchParams.delete('view'); history.replaceState(history.state, '', url) }
    memoryPreference=next
    try{localStorage.setItem(MAP_PRESENTATION_KEY,next)}catch{/* In-memory switching must work even when storage is full. */}
    window.dispatchEvent(new Event(CHANGE_EVENT))
  },[supported])
  return { mode, supported, setMode }
}
