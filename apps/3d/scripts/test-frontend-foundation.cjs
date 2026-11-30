const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const ts = require('typescript')

const root = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const json = (file) => JSON.parse(read(file))
const cache = new Map()

// Execute the real data-only TypeScript modules without requiring a browser.
function loadDataModule(filename) {
  const absolute = path.resolve(root, filename)
  if (cache.has(absolute)) return cache.get(absolute).exports
  if (absolute.endsWith('.json')) return JSON.parse(fs.readFileSync(absolute, 'utf8'))
  const source = fs.readFileSync(absolute, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: absolute,
  }).outputText
  const module = { exports: {} }
  cache.set(absolute, module)
  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `Unexpected runtime dependency in data module: ${specifier}`)
    const target = path.resolve(path.dirname(absolute), specifier)
    const resolved = [target, `${target}.ts`, `${target}.json`].find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
    assert.ok(resolved, `Cannot resolve ${specifier}`)
    return loadDataModule(resolved)
  }
  new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports)
  return module.exports
}

function stringConstant(filename, name) {
  const source = ts.createSourceFile(filename, read(filename), ts.ScriptTarget.ES2022, true)
  let value
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(source) === name && declaration.initializer && ts.isStringLiteral(declaration.initializer)) {
        value = declaration.initializer.text
      }
    }
  }
  assert.equal(typeof value, 'string', `Missing string constant ${name}`)
  return value
}

function readSceneEnvelope(filename) {
  assert.ok(filename.endsWith('.json'), 'Scene payload should use a JSON envelope to avoid archive interception')
  const envelope = json(`public/scene/trench/${filename}`)
  assert.equal(envelope.encoding, 'gzip-base64')
  assert.equal(typeof envelope.data, 'string')
  assert.ok(envelope.data.length > 0)
  assert.match(envelope.sha256, /^[0-9a-f]{64}$/)
  const compressed = Buffer.from(envelope.data, 'base64')
  assert.equal(compressed[0], 31)
  assert.equal(compressed[1], 139)
  const raw = zlib.gunzipSync(compressed)
  assert.equal(raw.length, envelope.rawBytes, `${filename}: raw byte length mismatch`)
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), envelope.sha256, `${filename}: checksum mismatch`)
  return { raw, compressedBytes: compressed.length }
}

const checks = []
function check(name, run) {
  run()
  checks.push(name)
  console.log(`PASS ${name}`)
}

const { MAPS, MAP_BY_ID } = loadDataModule('src/config/maps.ts')
const scene = json('public/scene/trench/manifest.json')
const surface = json('public/maps/trench-surfaces-v4/manifest.json')
const basemap = json('public/maps/trench-pc-v1/manifest.json')
const calibration = json('src/config/mapMetricCalibration.json').maps.trench

check('The full original 2D map catalog remains available; only Trench adds 3D', () => {
  assert.equal(MAPS.length, 13)
  assert.deepEqual(Object.keys(MAP_BY_ID), MAPS.map(map => map.id))
  const { THREE_MAP_IDS } = loadDataModule('src/config/mapSceneRegistry.ts')
  assert.deepEqual([...THREE_MAP_IDS], ['trench'])
  assert.equal(MAP_BY_ID.trench.tileUrl, calibration.tileUrl)
  assert.equal(MAP_BY_ID.trench.metersPerMapUnit, 4.6875)
  for (const map of MAPS.filter(map => map.tileUrl.startsWith('/'))) assert.ok(fs.existsSync(path.join(root, 'public', path.dirname(map.tileUrl))), map.id)
})

check('Original default map, saved maps and unknown-map fallbacks retain 2D behavior', () => {
  const filename = 'src/App.tsx'
  const source = ts.createSourceFile(filename, read(filename), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  let initialMapExpression
  let configExpression
  const visit = (node) => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isArrayBindingPattern(node.name) && node.name.elements.some((element) => ts.isBindingElement(element) && element.name.getText(source) === 'mapId')) {
        assert.ok(node.initializer && ts.isCallExpression(node.initializer))
        initialMapExpression = node.initializer.arguments[0].getText(source)
      }
      if (ts.isIdentifier(node.name) && node.name.text === 'config' && node.initializer?.getText(source).includes('MAP_BY_ID')) configExpression = node.initializer.getText(source)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(typeof initialMapExpression, 'string')
  assert.equal(typeof configExpression, 'string')
  const chooseMap = new Function('persisted', 'cinematicDemoMap', 'MAP_BY_ID', `return (${initialMapExpression})`)
  for (const [persisted, demoMap, expected] of [[null, null, 'ascent'], [{}, null, 'ascent'], [{ lastMapId: 'ascent' }, null, 'ascent'], [{ lastMapId: 'unknown' }, 'ascent', 'ascent'], [{ lastMapId: 'trench' }, null, 'trench'], [null, 'trench', 'trench']]) {
    assert.equal(chooseMap(persisted, demoMap, MAP_BY_ID), expected)
  }
  const chooseConfig = new Function('mapId', 'MAP_BY_ID', `return (${configExpression})`)
  assert.equal(chooseConfig('trench', MAP_BY_ID), MAP_BY_ID.trench)
  for (const mapId of ['ascent', '', 'unknown']) assert.equal(chooseConfig(mapId, MAP_BY_ID), MAP_BY_ID.ascent)
})

check('2D and 3D share the original storage and mode synchronization contract', () => {
  const keys = [
    require('./lib/load-config-module.cjs').createConfigLoader(root)('src/utils/storage.ts').APP_STORAGE_KEY,
    stringConstant('src/utils/modeConfigStorage.ts', 'MODE_CONFIG_STORAGE_KEY'),
    stringConstant('src/utils/modeConfigStorage.ts', 'MODE_CONFIG_SYNC_CHANNEL'),
    stringConstant('src/utils/modeConfigStorage.ts', 'MODE_CONFIG_SYNC_MESSAGE'),
  ]
  assert.deepEqual(keys, ['deltaforce-tactical-map-v1', 'deltaforce-mode-configs-v1', 'deltaforce-mode-config-sync-v1', 'deltaforce-mode-config-sync'])
  assert.equal(new Set(keys).size, keys.length)
  for (const filename of ['src/App.tsx', 'src/utils/storage.ts', 'src/utils/modeConfigStorage.ts', 'src/components/ModeConfigWorkbench.tsx']) {
    const source = read(filename)
    assert.ok(!source.includes("'deltaforce-3d-"), `${filename} still uses isolated experimental storage`)
  }
})

check('Every local basemap tile is present with its recorded length', () => {
  assert.equal(basemap.mapId, 'trench')
  assert.equal(basemap.sourcePlatform, 'pc')
  assert.ok(basemap.tiles.length > 0)
  for (const tile of basemap.tiles) {
    const filename = path.join(root, 'public/maps/trench-pc-v1', tile.file)
    assert.equal(fs.statSync(filename).size, tile.bytes, `Invalid basemap tile ${tile.file}`)
  }
  for (const filename of ['public/nav_title.png', 'public/favicon.svg', 'public/icons.svg']) assert.ok(fs.statSync(path.join(root, filename)).size > 0)
})

check('2D coordinates, height tiles and 3D scene agree at the corners and center', () => {
  assert.equal(scene.mapId, 'trench')
  assert.equal(scene.sourcePlatform.toLowerCase(), 'pc')
  assert.equal(scene.coordinateSystem, 'three-y-up-meters')
  assert.equal(scene.metersPerMapUnit, surface.metersPerMapUnit)
  assert.deepEqual(scene.mapBounds, surface.mapBounds)
  assert.equal(surface.tileUrl, calibration.surfaceReferenceTileUrl)
  assert.equal(calibration.tileUrl, MAP_BY_ID.trench.tileUrl)
  const metersPerUnit = calibration.worldExtentXYcm[0] * 2 / 100 / calibration.mapUnitsXY[0]
  assert.equal(metersPerUnit, scene.metersPerMapUnit)
  const [centerX, centerY] = calibration.worldCenterXYcm
  const [extentX, extentY] = calibration.worldExtentXYcm
  for (const [dx, dy] of [[-1, -1], [0, 0], [1, 1], [-1, 1], [1, -1]]) {
    const ueX = centerX + dx * extentX
    const ueY = centerY + dy * extentY
    const lng = (ueX - (centerX - extentX)) * 256 / (extentX * 2)
    const lat = -(ueY - (centerY - extentY)) * 256 / (extentY * 2)
    const worldX = (lng - 128) * metersPerUnit
    const worldZ = (-lat - 128) * metersPerUnit
    assert.equal(worldX, dx * 600)
    assert.equal(worldZ, dy * 600)
    assert.equal(worldX, ueX / 100 - centerX / 100)
    assert.equal(worldZ, ueY / 100 - centerY / 100)
  }
  assert.equal(scene.terrain.minX, -600)
  assert.equal(scene.terrain.minZ, -600)
  assert.equal((scene.terrain.width - 1) * scene.terrain.step, 1200)
  assert.equal((scene.terrain.height - 1) * scene.terrain.step, 1200)
  assert.equal(surface.columns * surface.stepMeters, 1200)
  assert.equal(surface.rows * surface.stepMeters, 1200)
})

check('Height tiles decode and match their independent integrity records', () => {
  for (const tile of surface.tiles) {
    const filename = `public/maps/trench-surfaces-v4/${tile.file}`
    assert.equal(fs.statSync(path.join(root, filename)).size, tile.bytes, filename)
  }
  for (const tile of [surface.tiles[0], surface.tiles[Math.floor(surface.tiles.length / 2)], surface.tiles.at(-1)]) {
    const envelope = json(`public/maps/trench-surfaces-v4/${tile.file}`)
    const raw = zlib.gunzipSync(Buffer.from(envelope.data, 'base64'))
    assert.equal(raw.length, tile.rawBytes)
    assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), tile.rawSha256)
    assert.equal(raw.readUInt32LE(0), 0x3146534d)
    const width = raw.readUInt16LE(4)
    const height = raw.readUInt16LE(6)
    assert.equal(raw.readUInt32LE(12), (width + 1) * (height + 1))
  }
})

check('Scene geometry has valid index ranges, matrices and compressed payloads', () => {
  const { raw, compressedBytes } = readSceneEnvelope(scene.geometry.url)
  assert.equal(raw.length, scene.geometry.byteLength)
  assert.equal(compressedBytes, scene.geometry.compressedBytes)
  assert.equal(fs.statSync(path.join(root, 'public/scene/trench', scene.geometry.url)).size, scene.geometry.transportBytes)
  let instances = 0
  let uniqueTriangles = 0
  const materialIds = new Set(scene.materials.map((material) => material.id))
  for (const mesh of scene.geometry.meshes) {
    assert.ok(materialIds.has(mesh.material), mesh.name)
    assert.equal(mesh.normals.count, mesh.positions.count, mesh.name)
    const vertices = mesh.positions.count
    const quantized = mesh.positions.componentType === 'uint16', positionStride = quantized ? 2 : 4
    assert.ok(mesh.positions.byteOffset >= 0 && mesh.positions.byteOffset + vertices * positionStride * 3 <= raw.length, mesh.name)
    if (quantized) {
      assert.equal(mesh.positions.min.length, 3); assert.equal(mesh.positions.scale.length, 3)
      assert.ok(mesh.positions.maxWorldErrorMeters <= .02, mesh.name)
    }
    for (let i = 0; i < vertices * 3; i++) {
      const value = quantized ? raw.readUInt16LE(mesh.positions.byteOffset + i * 2) * mesh.positions.scale[i % 3] + mesh.positions.min[i % 3] : raw.readFloatLE(mesh.positions.byteOffset + i * 4)
      assert.ok(Number.isFinite(value), mesh.name)
    }
    // The runtime stores normalized normals in signed bytes, not float32.
    assert.ok(mesh.normals.byteOffset >= 0 && mesh.normals.byteOffset + vertices * 3 <= raw.length, mesh.name)
    for (let i = 0; i < vertices; i++) {
      const offset = mesh.normals.byteOffset + i * 3
      const magnitude = Math.hypot(raw.readInt8(offset), raw.readInt8(offset + 1), raw.readInt8(offset + 2)) / 127
      assert.ok(magnitude <= 1.02, `${mesh.name}: invalid normalized normal`)
    }
    const stride = mesh.indices.componentType === 'uint16' ? 2 : 4
    assert.ok(mesh.indices.byteOffset + mesh.indices.count * stride <= raw.length, mesh.name)
    for (let i = 0; i < mesh.indices.count; i++) {
      const offset = mesh.indices.byteOffset + i * stride
      const index = stride === 2 ? raw.readUInt16LE(offset) : raw.readUInt32LE(offset)
      assert.ok(index < vertices, `${mesh.name}: index outside vertex array`)
    }
    assert.equal(mesh.indices.count / 3, mesh.triangles)
    assert.ok(mesh.instances.byteOffset + mesh.instances.count * 64 <= raw.length, mesh.name)
    for (let i = 0; i < mesh.instances.count * 16; i++) assert.ok(Number.isFinite(raw.readFloatLE(mesh.instances.byteOffset + i * 4)), mesh.name)
    instances += mesh.instances.count
    uniqueTriangles += mesh.triangles
  }
  assert.equal(instances, scene.stats.instances)
  assert.equal(uniqueTriangles, scene.stats.trianglesUnique)
  const { raw: heightRaw, compressedBytes: heightCompressedBytes } = readSceneEnvelope(scene.terrain.url)
  const heightStride = scene.terrain.componentType === 'uint16-le' ? 2 : 4
  assert.equal(heightRaw.length, scene.terrain.width * scene.terrain.height * heightStride)
  assert.equal(heightCompressedBytes, scene.terrain.compressedBytes)
  assert.equal(fs.statSync(path.join(root, 'public/scene/trench', scene.terrain.url)).size, scene.terrain.transportBytes)
  let minHeight = Infinity
  let maxHeight = -Infinity
  for (let i = 0; i < heightRaw.length; i += heightStride) {
    const value = heightStride === 2 ? heightRaw.readUInt16LE(i) * scene.terrain.heightScale + scene.terrain.heightOffset : heightRaw.readFloatLE(i)
    assert.ok(Number.isFinite(value))
    minHeight = Math.min(minHeight, value)
    maxHeight = Math.max(maxHeight, value)
  }
  assert.ok(Math.abs(minHeight - scene.terrain.minHeight) <= .006)
  assert.ok(Math.abs(maxHeight - scene.terrain.maxHeight) <= .006)
  assert.ok(scene.terrain.maxErrorMeters <= .005001)
})

check('Fine scene payloads, UV/material bindings and base/optional resource budgets pass integrity checks', () => {
  const folder = 'public/scene/trench/'
  const detail = scene.geometry.detail
  const { raw: detailRaw } = readSceneEnvelope(detail.url)
  const { raw: baseRaw } = readSceneEnvelope(scene.geometry.url)
  let texturedPlacements = 0
  for (const [raw, meshes] of [[baseRaw, scene.geometry.meshes], [detailRaw, detail.meshes]]) {
    for (const mesh of meshes) {
      const count = mesh.positions.count
      assert.equal(mesh.uvs.count, count)
      assert.equal(mesh.tiles.count, count)
      assert(mesh.uvs.byteOffset + count * 4 <= raw.length)
      assert(mesh.tiles.byteOffset + count <= raw.length)
      const tiles = raw.subarray(mesh.tiles.byteOffset, mesh.tiles.byteOffset + count)
      assert(tiles.every(tile => tile < 64))
      if (mesh.instances && tiles.some(tile => tile >= 8)) texturedPlacements += mesh.instances.count
      for (let i = 0; i < count * 2; i++) assert(Number.isFinite(raw.readUInt16LE(mesh.uvs.byteOffset + i * 2) * mesh.uvs.scale[i % 2] + mesh.uvs.min[i % 2]))
      const stride = mesh.indices.componentType === 'uint16' ? 2 : 4
      const index = i => stride === 2 ? raw.readUInt16LE(mesh.indices.byteOffset + i * stride) : raw.readUInt32LE(mesh.indices.byteOffset + i * stride)
      for (let i = 0; i < mesh.indices.count; i += 3) {
        const a = index(i), b = index(i + 1), c = index(i + 2)
        assert(a < count && b < count && c < count)
        assert.equal(tiles[a], tiles[b]); assert.equal(tiles[a], tiles[c])
      }
      if (!mesh.instances) {
        const base = scene.geometry.meshes.find(item => item.id === mesh.id)
        assert(base && base.indices.count < mesh.indices.count)
        assert(base.instances.count <= 4)
      }
    }
  }
  assert(texturedPlacements > 5000, `${texturedPlacements}: source texture coverage unexpectedly regressed`)
  assert.equal(detail.meshes.length, 24)
  assert.equal(scene.geometry.atlas.averageColors.length, 64 * 3)
  const report = json(folder + 'build-report.json')
  const names = ['manifest.json', scene.geometry.url, scene.terrain.url, scene.terrain.textureUrl, scene.terrain.detailTextureUrl, detail.url, scene.geometry.atlas.colorUrl, scene.geometry.atlas.normalUrl]
  const baseTotal = names.reduce((sum, name) => sum + fs.statSync(path.join(root, folder, name)).size, 0)
  let optionalTotal = 0
  if (scene.geometry.closeupUrl) {
    const closeup = json(folder + scene.geometry.closeupUrl)
    const { raw } = readSceneEnvelope(closeup.url)
    for (const mesh of closeup.meshes) {
      const base = scene.geometry.meshes.find(item => item.id === mesh.id)
      assert(base && mesh.indices.count > base.indices.count)
      assert(mesh.positions.byteOffset + mesh.positions.count * 6 <= raw.length)
      assert(mesh.uvs.byteOffset + mesh.uvs.count * 4 <= raw.length)
      assert(mesh.tiles.byteOffset + mesh.tiles.count <= raw.length)
      assert(raw.subarray(mesh.tiles.byteOffset,mesh.tiles.byteOffset+mesh.tiles.count).every(tile=>tile < closeup.atlas.grid**2))
    }
    optionalTotal = [scene.geometry.closeupUrl,closeup.url,closeup.atlas.colorUrl,closeup.atlas.normalUrl]
      .reduce((sum,name)=>sum+fs.statSync(path.join(root,folder,name)).size,0)
    assert.equal(report.closeupRuntimeBytes,optionalTotal)
    assert(closeup.limits.maxInstances <= 64 && closeup.limits.maxTriangles <= 180000)
  }
  const total = baseTotal + optionalTotal
  assert.equal(report.runtimeBytes, total)
  assert.equal(report.initialRuntimeBytes + report.deferredRuntimeBytes, total)
  assert(baseTotal <= 7.5 * 1024 * 1024)
  assert(total <= 10 * 1024 * 1024)
})

console.log(`\n${checks.length} foundation checks passed.`)
