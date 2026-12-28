import { useEffect } from 'react'
import * as L from 'leaflet'
import { useMap } from 'react-leaflet'
import type { OspreyFlight } from '../config/skyportOsprey'
import { createOspreyFlightLayer } from '../utils/ospreyFlightLayer'
import { publicPath } from '../utils/publicPath'
import '../styles/ospreyFlight.css'

export default function OspreyFlightLayer({ flight, interactive }: { flight: OspreyFlight; interactive: boolean }) {
  const map = useMap()
  useEffect(() => {
    const layer = createOspreyFlightLayer(L, flight, publicPath(flight.iconUrl), interactive).addTo(map)
    return () => { layer.remove() }
  }, [map, flight, interactive])
  return null
}
