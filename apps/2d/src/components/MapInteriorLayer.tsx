import { ImageOverlay } from 'react-leaflet'
import type { MapInteriorOverlay } from '../types'
import { publicPath } from '../utils/publicPath'

/** Shared scene geometry below tactical layers, in the rotating tile pane. */
export default function MapInteriorLayer({ overlays }: { overlays: readonly MapInteriorOverlay[] }) {
  return <>{overlays.map((overlay, index) => (
    <ImageOverlay key={overlay.id} url={publicPath(overlay.url)} bounds={overlay.bounds}
      pane="tilePane" zIndex={5 + index} interactive={false} alt={overlay.label}
      className="map-interior-overlay" />
  ))}</>
}
