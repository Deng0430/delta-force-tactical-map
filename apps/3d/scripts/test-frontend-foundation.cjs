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

function readSceneEnvelope(filename, mapId = 'trench') {
  assert.ok(filename.endsWith('.json'), 'Scene payload should use a JSON envelope to avoid archive interception')
  const envelope = json(`public/scene/${mapId}/${filename}`)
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

check('The full 2D catalog remains available; each 3D map has its own scene', () => {
  assert.equal(MAPS.length, 13)
  assert.deepEqual(Object.keys(MAP_BY_ID), MAPS.map(map => map.id))
  const { THREE_MAP_IDS } = loadDataModule('src/config/mapSceneRegistry.ts')
  assert.equal(THREE_MAP_IDS.size, 9)
  for (const id of THREE_MAP_IDS) {
    assert.ok(MAP_BY_ID[id])
    const manifest = json(`public/scene/${id==='trench'?'trench/compact':id}/manifest.json`)
    assert.equal(manifest.mapId, id)
  }
  assert.equal(MAP_BY_ID.trench.tileUrl, calibration.tileUrl)
  assert.equal(MAP_BY_ID.trench.metersPerMapUnit, 4.6875)
  for (const map of MAPS.filter(map => map.tileUrl.startsWith('/'))) assert.ok(fs.existsSync(path.join(root, '../2d/public', path.dirname(map.tileUrl))), map.id)
})

check('Additional scene payloads match their own registration, atlas and indexed geometry', () => {
  const records = json('src/config/mapMetricCalibration.json').maps
  const { THREE_MAP_IDS } = loadDataModule('src/config/mapSceneRegistry.ts')
  for (const id of THREE_MAP_IDS) {
    const folder = id==='trench'?'trench/compact':id
    const dir = 'public/scene/'+folder+'/'
    const { geometry, terrain, stats, source, metersPerMapUnit, registration } = json(dir+'manifest.json')
    const load = url => fs.readFileSync(path.join(root, dir, url))
    assert.equal(registration,'calibrated')
    assert.deepEqual(source.center,records[id].worldCenterXYcm.map(x=>x/100))
    assert.deepEqual(source.rotation,records[id].worldToMapPlaneFromBlender ?? [[1,0],[0,1]])
    const scale = MAP_BY_ID[id].metersPerMapUnit ?? loadDataModule('src/config/mapMetricCalibration.ts').metersPerMapUnitForBasemap(id, MAP_BY_ID[id].tileUrl)
    assert.ok(Math.abs(metersPerMapUnit - scale)<1e-9, id)
    assert.equal(readSceneEnvelope(terrain.url,folder).raw.length,4*terrain.width*terrain.height)
    for (const url of [terrain.textureUrl,geometry.colorAtlas.colorUrl]) assert.equal(load(url).toString('ascii',8,12),'WEBP')
    const urls = [geometry.url,...geometry.additionalUrls]
    assert.equal(new Set(urls).size,urls.length)
    const data = Buffer.concat(urls.map(url=>{
      const { raw } = readSceneEnvelope(url,folder)
      assert.ok(raw.length <= 8 * 1024 * 1024)
      return raw
    }))
    assert.equal(data.length,stats.rawBytes)
    assert.equal(geometry.meshes.length,stats.meshes)
    let instances = 0, triangles = 0
    for (const mesh of geometry.meshes) {
      const count = mesh.positions.count
      const indexType = mesh.indices.componentType==='uint32' ? Uint32Array : Uint16Array
      for(const range of [mesh.indices,mesh.overview].filter(Boolean)) {
        const indices = new indexType(data.buffer,data.byteOffset+range.byteOffset,range.count)
        assert.ok(range.count%3===0 && indices.every(i=>i<count),id+': '+mesh.name)
      }
      const tiles = new Uint16Array(data.buffer,data.byteOffset+mesh.tiles.byteOffset,count)
      assert.ok(tiles.every(t=>t<stats.materials && t<geometry.colorAtlas.grid**2))
      const transforms = new Float32Array(data.buffer,data.byteOffset+mesh.instances.byteOffset,16*mesh.instances.count)
      assert.ok(transforms.every(Number.isFinite))
      triangles += mesh.indices.count/3 * mesh.instances.count
      instances += mesh.instances.count
    }
    assert.equal(instances,stats.instances)
    assert.equal(triangles,stats.triangles)
    const layer=geometry.layers.breakables
    assert.equal(Object.values(layer.byModel).reduce((sum,n)=>sum+n,0),layer.added,id+' supplemental accounting')
    if (id==='trench') {
      const fence=geometry.meshes.filter(m=>m.name==='SM_Commercial_Resort_Fencing_01a')
      assert.equal(fence.reduce((sum,m)=>sum+m.instances.count,0),39,'A fence must not be duplicated')
      assert(fence.every(m=>m.indices.count===1848*3),'retain full near fence and wire geometry')
    }
    if (id==='brokentrack') {
      const boards=geometry.meshes.filter(m=>/^SM_M_Industrial_Tools_WoodenBoard_(04a?|10)$/.test(m.name))
      assert.equal(boards.reduce((sum,m)=>sum+m.instances.count,0),38)
      const {instances:r}=boards.find(m=>m.name.endsWith('_04a'))
      const poses=new Float32Array(data.buffer,data.byteOffset+r.byteOffset,16*r.count)
      // A board under InterActor: rotation maps local X to vertical; its
      // centre must not be replaced by the origin of the donor map.
      assert(Array.from({length:r.count},(_,i)=>poses.subarray(i*16,i*16+16)).some(m=>
        Math.hypot(m[12]-301.2081,m[13]-2.3388,m[14]-144.0547)<.005 && m[1]>.999))
    }
    if (id==='colosseum') {
      assert.equal(layer.byModel['variant:SM_C_Ground_Colosseum_S5_Wall_06'],74)
      assert.equal(layer.byModel['variant:SM_C_Ground_Colosseum_S5_Wall_07'],79)
    }
  }
})

check('Mobile source objective centers recover Fault and Colosseum overlay coordinates within 1 cm', () => {
  // SceneComponent.RelativeLocation from the two local Breakthrough packages,
  // ordered by the application (Colosseum D2 and D3 use native D3 and D4).
  const anchors = {
    fault: [[187120.953125,-169252.734375],[201515.765625,-185716.09375],[213987.15625,-189539.171875],
      [220170.21875,-207254.703125],[222309.828125,-218459.96875]],
    colosseum: [[137221.390625,-77242.15625],[100839.6796875,-69097.9765625],[86226.625,-75036.8671875],
      [109736.4609375,-74076.2265625],[90706.125,-104700.5234375],[77083.9375,-104564.09375],
      [112242.0546875,-112793.1953125],[97156.984375,-120133.2578125],[115855.984375,-99453.2578125]],
  }
  for (const [id,origins] of Object.entries(anchors)) {
    const {source, metersPerMapUnit:scale} = json('public/scene/'+id+'/manifest.json')
    const points = json('../2d/src/config/mobilePcParitySnapshot.json').maps[id].stages.flatMap(s=>s.points.filter(p=>p.capturable?.length))
    assert.equal(points.length,origins.length)
    points.forEach(({lat,lng},i)=>{
      const x = source.center[0]+(lng-128)*scale, y = source.center[1]+(-lat-128)*scale
      assert.ok(Math.hypot(x-origins[i][0]/100,y-origins[i][1]/100)<.01,id+': '+i)
    })
  }
})

check('Original default map, saved maps and unknown-map fallbacks retain 2D behavior', () => {
  const filename = '../2d/src/App.tsx'
  const source = ts.createSourceFile(filename, read(filename), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  let initialMapExpression
  let configExpression
  const visit = (node) => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isArrayBindingPattern(node.name) && node.name.elements.some((element) => ts.isBindingElement(element) && element.name.getText(source) === 'mapId')) {
        assert.ok(node.initializer && ts.isCallExpression(node.initializer))
        initialMapExpression = node.initializer.arguments[0].getText(source)
      }
      if (ts.isIdentifier(node.name) && node.name.text === 'config' && node.initializer?.getText(source).includes('MAP_BY_ID')) {
        const call = node.initializer.arguments[0].body
        assert.equal(call.expression.getText(source), 'mapConfigForStage')
        configExpression = call.arguments[0].getText(source)
      }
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
    stringConstant('../2d/src/utils/modeConfigStorage.ts', 'MODE_CONFIG_STORAGE_KEY'),
    stringConstant('../2d/src/utils/modeConfigStorage.ts', 'MODE_CONFIG_SYNC_CHANNEL'),
    stringConstant('../2d/src/utils/modeConfigStorage.ts', 'MODE_CONFIG_SYNC_MESSAGE'),
  ]
  assert.deepEqual(keys, ['deltaforce-tactical-map-v1', 'deltaforce-mode-configs-v1', 'deltaforce-mode-config-sync-v1', 'deltaforce-mode-config-sync'])
  assert.equal(new Set(keys).size, keys.length)
  for (const filename of ['src/App.tsx', 'src/utils/storage.ts', 'src/utils/modeConfigStorage.ts', 'src/components/ModeConfigWorkbench.tsx']) {
    const source = read('../2d/' + filename)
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
  if(scene.geometry.objectsUrl){
    const objects=json(folder+scene.geometry.objectsUrl),{raw}=readSceneEnvelope(objects.url)
    const addedBytes=[scene.geometry.objectsUrl,objects.url].reduce((sum,name)=>sum+fs.statSync(path.join(root,folder,name)).size,0)
    assert.equal(report.detailObjectBytes,addedBytes)
    assert.equal(report.completeRuntimeBytes,total+addedBytes)
    assert.equal(objects.stats.instances,objects.meshes.reduce((sum,m)=>sum+m.instances.count,0))
    assert(objects.stats.instances>6000);assert(objects.meshes.length>=100)
    const provenance=json(folder+'objects/source-evidence.json')
    assert.equal(provenance.reduce((sum,item)=>sum+item.instances,0),objects.stats.instances)
    assert.equal(provenance.find(item=>item.asset.endsWith('/SM_M_Building_Residential_shed_04')).instances,7)
    assert.equal(provenance.find(item=>item.asset.endsWith('/SM_H_Fence_MetalGuardRail_512_01')).instances,38)
    const actors=new Set(provenance.flatMap(item=>item.components.map(c=>c.actor).filter(Boolean)))
    assert.equal([...actors].filter(a=>a.startsWith('BP_SceneMachineGun_C_')).length,4)
    assert.equal([...actors].filter(a=>a.startsWith('BP_VehicleSupplyStation')).length,9)
    assert(addedBytes<=3*1024*1024)
    for(const mesh of objects.meshes){
      assert(mesh.positions.byteOffset+mesh.positions.count*6<=raw.length)
      assert(mesh.normals.byteOffset+mesh.normals.count*3<=raw.length)
      assert(mesh.instances.byteOffset+mesh.instances.count*64<=raw.length)
      const bytes=mesh.indices.componentType==='uint32'?4:2
      for(let i=0;i<mesh.indices.count;i++)assert((bytes===4?raw.readUInt32LE(mesh.indices.byteOffset+i*4):raw.readUInt16LE(mesh.indices.byteOffset+i*2))<mesh.positions.count)
    }
  }
})

console.log(`\n${checks.length} foundation checks passed.`)
