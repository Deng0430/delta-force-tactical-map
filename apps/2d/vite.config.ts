import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const sharedUi = new URL('../../packages/ui/', import.meta.url)
const sharedCore = new URL('../../packages/core/', import.meta.url)

function pagesOptions() {
  // configure-pages provides '' for a domain-root site and '/repo' for a project site.
  const raw = process.env.DELTAFORCE_PAGES_BASE ?? '/delta-force-tactical-map'
  const segments = raw.replace(/^\/|\/$/g, '').split('/').filter(Boolean)
  if ((raw !== '' && !raw.startsWith('/')) || raw.includes('//')
    || segments.some((segment) => !/^[a-zA-Z0-9_.-]+$/.test(segment) || segment === '.' || segment === '..')) {
    throw new Error('DELTAFORCE_PAGES_BASE must be a root-relative site path (for example /delta-force-tactical-map).')
  }
  const base = segments.length ? `/${segments.join('/')}/` : '/'
  return { base, define: { __DELTAFORCE_SITE_BASE__: JSON.stringify(base) } }
}

// demo/ 目录为本地录屏素材（.gitignore 忽略），存在时才加入构建入口
const demoEntries = {
  cinematicDemoV001: 'demo/v0.0.1/app/cinematic-demo.html',
  cinematicDemoV010: 'demo/v0.1.0/app/cinematic-demo.html',
  cinematicDemoV014: 'demo/v0.1.4/app/cinematic-demo.html',
  videoCoverV010: 'demo/v0.1.0/app/video-cover.html',
  videoCover4x3V010: 'demo/v0.1.0/app/video-cover-4x3.html',
  videoCoverV014: 'demo/v0.1.4/app/video-cover.html',
  videoCover4x3V014: 'demo/v0.1.4/app/video-cover-4x3.html',
}

export default defineConfig(({ mode }) => ({
  ...(mode === 'pages' ? pagesOptions() : {}),
  plugins: [react()],
  resolve: {
    alias: { '@deltaforce/ui': fileURLToPath(new URL('src', sharedUi)) },
    // External UI source must use this app's single React instance.
    dedupe: ['react', 'react-dom'],
  },
  // 显式预构建运行依赖，避免冷启动时遍历大型源码/地图数据依赖图。
  // 新增第三方运行依赖时同步维护 include；录屏页面仍可按 URL 单独访问。
  optimizeDeps: {
    noDiscovery: true,
    entries: ['index.html', 'mode-config.html'],
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-leaflet',
      'leaflet',
      'leaflet-draw',
      'leaflet-rotate',
      '@tiptap/extension-image',
      '@tiptap/markdown',
      '@tiptap/react',
      '@tiptap/starter-kit',
      'html-to-image',
      '@tauri-apps/api/core',
      '@capacitor/core',
      '@capacitor/filesystem',
      '@capacitor/share',
    ],
  },
  build: {
    ...(mode === 'pages' ? { outDir: 'dist-pages', copyPublicDir: false } : {}),
    rollupOptions: {
      input: {
        main: 'index.html',
        modeConfig: 'mode-config.html',
        ...(mode === 'release' || mode === 'pages' ? {} : Object.fromEntries(Object.entries(demoEntries).filter(([, entry]) => existsSync(entry)))),
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(sharedUi), fileURLToPath(sharedCore)] },
    watch: {
      // .gitignore 不控制 Vite 文件监听。不要遍历工具链、原始素材及编译缓存；
      // 大型底图包仍跳过监听。室内图目录只有少量文件，需要让 Vite
      // 把运行期间新增的图片纳入 public 文件索引。
      ignored: [
        '**/.tools/**',
        '**/.venv/**',
        '**/src-tauri/**',
        '**/android/**',
        '**/electron/**',
        '**/source/**',
        '**/map_source/**',
        /(?:^|[\\/])public[\\/]maps[\\/](?![^\\/]+-interior-v\d+(?:[\\/]|$))[^\\/]+/,
        '**/tmp/**',
        '**/release/**',
        '**/release-*/**',
        '**/electron-dist-*/**',
        '**/dist-ssr/**',
        '**/out/**',
      ],
    },
  },
}))
