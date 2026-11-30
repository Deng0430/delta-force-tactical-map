import { useMemo } from 'react'

type MarkerPosition = [lat: number, lng: number]

export function useTacticalMarkerPosition(lat: number, lng: number): MarkerPosition
export function useTacticalMarkerPosition(lat: number | null, lng: number | null): MarkerPosition | null
export function useTacticalMarkerPosition(lat: number | null, lng: number | null): MarkerPosition | null {
  // React-Leaflet compares by reference and calls setLatLng for every new tuple.
  // Keep unrelated renders from restoring the pre-drag position before dragend.
  return useMemo(() => lat == null || lng == null ? null : [lat, lng], [lat, lng])
}
