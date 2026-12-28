import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import type { Plugin, ResolvedConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { serveTrenchAsset } from './electron/trench-static.cjs'
import { copyTrenchReleasePublic } from './scripts/trenchReleaseAssets.ts'
import { THREE_MAP_IDS } from './src/config/mapSceneRegistry.ts'

const sharedUi = new URL('../../packages/ui/', import.meta.url)
const sharedCore = new URL('../../packages/core/', import.meta.url)
const flatSource = fileURLToPath(new URL('../2d/src/', import.meta.url))
const publicDir = fileURLToPath(new URL('../2d/public/', import.meta.url))
const appDir = fileURLToPath(new URL('.', import.meta.url))
const generated = path.join(appDir,'public/scene')
const shared = path.resolve(process.env.DELTAFORCE_RESOURCES_DIR || path.join(appDir,'../../../delta-force-resources'), 'runtime/3d')
const sceneRoot = path.resolve(process.env.DELTAFORCE_SCENE_DIR || (existsSync(generated) ? generated : shared))
const present = [...THREE_MAP_IDS].filter(id => existsSync(path.join(sceneRoot, id, id === 'trench' ? 'compact' : '', 'manifest.json')))

const liveTrenchAssets: Plugin = {
  name: 'live-trench-assets',
  configureServer({ config, middlewares }) {
    if(!config.publicDir)return
    const prefix = `${config.base}scene/`
    const root = path.resolve(config.root) === path.resolve(appDir) ? sceneRoot : path.join(config.root,'public','scene')
    middlewares.use((req, res, next) => {
      if (!req.url?.startsWith(prefix)) return next()
      serveTrenchAsset(req,res,root,req.url.slice(prefix.length).split('?')[0])
    })
  },
}

function releasePublic(withScenes:boolean):Plugin {
  let config:ResolvedConfig
  return {
    name:'trench-release-public',
    apply:'build',
    configResolved(resolved){config=resolved},
    async writeBundle(){
      if(config.publicDir)await copyTrenchReleasePublic(path.join(config.root,'public'),path.resolve(config.root,config.build.outDir),config.publicDir,withScenes,sceneRoot)
    },
  }
}

export default defineConfig(({mode}) => ({
  // Only a development/source checkout may build without models.
  plugins: [liveTrenchAssets, releasePublic(mode === 'unified' || present.length > 0), react()],
  define: { __AVAILABLE_SCENES__: JSON.stringify(present) },
  publicDir,
  resolve: {
    alias: { '@deltaforce/ui': fileURLToPath(new URL('src', sharedUi)) },
    // The projected overlay and WebGL bridge must share the same Leaflet
    // constructors, plugins, React context and hooks, including in dev.
    dedupe: ['react', 'react-dom', 'leaflet', 'react-leaflet', 'leaflet-draw', 'leaflet-rotate'],
  },
  optimizeDeps: { entries: ['index.html', 'mode-config.html'] },
  build: {
    outDir: mode === 'unified' ? '../2d/dist-unified' : 'dist',
    emptyOutDir: true,
    copyPublicDir: false,
    rollupOptions: {
      input: { main: 'index.html', modeConfig: 'mode-config.html' },
    },
  },
  server: {
    host: '127.0.0.1', port: 5174, strictPort: false,
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), flatSource, publicDir, fileURLToPath(sharedUi), fileURLToPath(sharedCore)] },
    // Asset generators publish their index only after complete generation.
    // Watching thousands of PNG writes caused full-reload/context churn.
    watch: { ignored: ['**/public/scene/**', '**/resources/**', '**/source/**', '**/android/**', '**/release/**', '**/tmp/**', '**/.venv/**'] },
  },
}))
