import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMap } from 'react-leaflet'
import * as L from 'leaflet'
import '../../../../packages/ui/styles/map-editor-map.css'

/** Reuse the map's control column instead of positioning tools over a sidebar. */
export default function ModeEditorMapControls({ children }: { children: ReactNode }) {
  const map = useMap()
  const [node, setNode] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const control = new L.Control({ position: 'topleft' })
    const element = L.DomUtil.create('div', 'mode-editor-map-controls')
    element.setAttribute('role', 'toolbar')
    element.setAttribute('aria-label', '地图编辑辅助工具')
    L.DomEvent.disableClickPropagation(element)
    L.DomEvent.disableScrollPropagation(element)
    control.onAdd = () => element
    control.addTo(map)
    setNode(element)
    return () => { control.remove() }
  }, [map])
  return node ? createPortal(children, node) : null
}
