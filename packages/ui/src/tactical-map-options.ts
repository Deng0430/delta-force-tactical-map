import { publicPath } from './public-path'

/** Keep the editing and tactical canvases on the same Leaflet gesture policy. */
export function tacticalMapOptions(mobileLayout: boolean) {
  const step = mobileLayout ? 0.5 : 1
  return {
    zoomDelta: step,
    zoomSnap: step,
    zoomControl: true,
    touchZoom: true,
    rotate: true,
    bearing: 0,
    rotateControl: false,
    touchRotate: false,
    attributionControl: false,
  }
}

export function tacticalBasemapOptions(config: { tileUrl: string; minZoom: number; maxZoom: number; maxNativeZoom: number }, minZoom: number) {
  return {
    url: publicPath(config.tileUrl),
    minZoom,
    // Do not request nonexistent low-resolution tiles when overzooming out.
    minNativeZoom: Math.ceil(config.minZoom),
    maxZoom: config.maxZoom,
    maxNativeZoom: config.maxNativeZoom,
    tileSize: 256,
  }
}

export function observeMapViewport(map: {
  getContainer: () => HTMLElement
  invalidateSize: (options: { animate: boolean; debounceMoveend: boolean }) => unknown
}) {
  const observer = new ResizeObserver(() => map.invalidateSize({ animate: false, debounceMoveend: true }))
  observer.observe(map.getContainer())
  return () => observer.disconnect()
}
