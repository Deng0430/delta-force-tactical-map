import { migrateLegacy3DStorage } from './utils/migrateLegacy3DStorage'
import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import 'leaflet-draw/dist/leaflet.draw.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import './index.css'
import './styles/mobile.css'
import App from './App'

migrateLegacy3DStorage()

ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
