import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const sharedUi = new URL('../../packages/ui/', import.meta.url)
const sharedCore = new URL('../../packages/core/', import.meta.url)

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@deltaforce/ui': fileURLToPath(new URL('src', sharedUi)) },
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: { entries: ['index.html', 'mode-config.html'] },
  build: {
    rollupOptions: {
      input: { main: 'index.html', modeConfig: 'mode-config.html' },
    },
  },
  server: {
    host: '127.0.0.1', port: 5174, strictPort: false,
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(sharedUi), fileURLToPath(sharedCore)] },
    watch: { ignored: ['**/resources/**', '**/source/**', '**/android/**', '**/release/**', '**/tmp/**', '**/.venv/**'] },
  },
})
