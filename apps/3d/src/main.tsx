import { migrateLegacy3DStorage } from './utils/migrateLegacy3DStorage'
import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import 'leaflet-draw/dist/leaflet.draw.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '../../2d/src/index.css'
import '../../2d/src/styles/mobile.css'
import App from './App'
import { initializeDesktop, showDesktopBootError } from '../../2d/src/platform/desktop'

void initializeDesktop().then(() => {
  migrateLegacy3DStorage()
  ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
  )
}).catch(showDesktopBootError)
