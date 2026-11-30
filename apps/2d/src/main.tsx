import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import 'leaflet-draw/dist/leaflet.draw.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import './index.css'
import './styles/mobile.css'
import App from './App'
import { initializeDesktop, showDesktopBootError } from './platform/desktop'

void initializeDesktop().then(() => ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)).catch(showDesktopBootError)
