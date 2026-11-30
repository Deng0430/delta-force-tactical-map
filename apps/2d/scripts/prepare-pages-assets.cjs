const fs = require('node:fs')
const path = require('node:path')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const appRoot = path.resolve(__dirname, '..')
const outputName = 'dist-pages'
const imageExtension = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i

function localAsset(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')
}

function relativeAsset(url) {
  if (!localAsset(url) || /[\\?#]/.test(url)) throw new Error(`Invalid Pages asset path: ${url}`)
  const parts = url.slice(1).split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) throw new Error(`Invalid Pages asset path: ${url}`)
  return parts.join('/')
}

function collectPagesAssets() {
  const load = createConfigLoader(appRoot)
  const { MAPS } = load('src/config/maps.ts')
  const { localMapTileUrls } = load('src/utils/mapTiles.ts')
  const { surfaceModelManifestForBasemap } = load('src/config/mapSurfaceModels.ts')
  const publicDir = path.join(appRoot, 'public')
  const assets = new Set(['favicon.svg', 'icons.svg', 'nav_title.png', 'updates.json'])

  function addIcons(relativeDir) {
    for (const entry of fs.readdirSync(path.join(publicDir, relativeDir), { withFileTypes: true })) {
      const relative = `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) addIcons(relative)
      else if (entry.isFile() && imageExtension.test(entry.name)) assets.add(relative)
    }
  }
  addIcons('icons')

  for (const map of MAPS) {
    for (const tileUrl of new Set([map.tileUrl, ...Object.values(map.stageTileUrls ?? {})])) {
      for (const url of localMapTileUrls({ ...map, tileUrl })) assets.add(relativeAsset(url))
      const url = surfaceModelManifestForBasemap(map.id, tileUrl)
      if (!url) continue
      const relative = relativeAsset(url)
      if (assets.has(relative)) continue
      const manifestFile = path.join(publicDir, relative)
      if (!fs.existsSync(manifestFile)) throw new Error(`Missing Pages asset: public/${relative}`)
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
      if (!Array.isArray(manifest.tiles) || !manifest.tiles.length) throw new Error(`Invalid height manifest: public/${relative}`)
      const tileDir = path.posix.dirname(relative)
      assets.add(relative)
      for (const tile of manifest.tiles) {
        if (!/^\d+_\d+\.json$/.test(tile.file)) throw new Error(`Invalid height tile in public/${relative}`)
        assets.add(`${tileDir}/${tile.file}`)
      }
    }
    for (const overlay of map.interiorOverlays ?? []) {
      if (localAsset(overlay.url)) assets.add(relativeAsset(overlay.url))
    }
  }
  return [...assets].sort()
}

function checkPagesAssets(assets) {
  const publicDir = fs.realpathSync(path.join(appRoot, 'public'))
  const files = []
  const missing = []
  for (const relative of assets) {
    const file = path.join(publicDir, relative)
    if (!fs.existsSync(file)) {
      missing.push(relative)
      continue
    }
    const real = fs.realpathSync(file)
    if (!real.startsWith(publicDir + path.sep) || !fs.statSync(real).isFile()) throw new Error(`Invalid Pages asset: public/${relative}`)
    files.push({ relative, real })
  }
  if (missing.length) {
    const list = missing.slice(0, 15).map((relative) => `  public/${relative}`).join('\n')
    throw new Error(`Missing ${missing.length} Pages runtime assets; add the required files to Git before deploying.\n${list}`)
  }
  const updates = files.find(({ relative }) => relative === 'updates.json')
  if (updates) {
    const { selectManifestUpdate } = createConfigLoader(appRoot)('src/utils/appUpdates.ts')
    selectManifestUpdate(JSON.parse(fs.readFileSync(updates.real, 'utf8')), '0.0.0', 'desktop')
  }
  return files
}

if (require.main === module) {
  const output = path.join(appRoot, outputName)
  for (const entry of ['index.html', 'mode-config.html']) {
    if (!fs.existsSync(path.join(output, entry))) throw new Error(`Build the Pages frontend first: missing ${outputName}/${entry}`)
  }
  const assets = checkPagesAssets(collectPagesAssets())
  for (const { relative, real } of assets) {
    const destination = path.join(output, relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(real, destination)
  }
  console.log(`GitHub Pages: copied ${assets.length} runtime assets to ${outputName}/.`)
}

module.exports = { collectPagesAssets, checkPagesAssets }
