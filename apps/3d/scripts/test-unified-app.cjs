const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const ts = require('typescript')
const ROOT = path.resolve(__dirname, '..')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/2d-base-manifest.json'), 'utf8'))
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
function assertSnapshot(file, text = false) {
  let data = fs.readFileSync(path.join(ROOT, file.path))
  if (file.path === 'src/config/mapMetricCalibration.json') {
    // Preserve the exact baseline of all six original calibrations; check the
    // new transforms independently against the surface and objective fixtures.
    const record = JSON.parse(data).maps.brokentrack
    const shared = JSON.parse(fs.readFileSync(path.join(ROOT,'../2d',file.path))).maps.brokentrack
    for (const field of ['tileUrl','mapUnitsXY','worldCenterXYcm','worldExtentXYcm','worldToMapPlaneFromBlender']) {
      assert.deepEqual(record[field],shared[field])
    }
    data = Buffer.from(data.toString('utf8').replace(/^    "(?:brokentrack|fault|colosseum)": \{[\s\S]*?^    \},\r?\n/gm,''))
  }
  const actual = hash(data)
  if (text && actual !== file.integratedSha256) {
    const lf = data.toString('utf8').replace(/\r\n/g, '\n')
    if ([hash(lf), hash(lf.replace(/\n/g, '\r\n'))].includes(file.integratedSha256)) return
  }
  assert.equal(actual, file.integratedSha256, file.path)
}
const checks = []
function test(name, run) { run(); checks.push(name); console.log('PASS', name) }
function loadModule(relative) {
  const module = { exports: {} }
  const result = ts.transpileModule(fs.readFileSync(path.join(ROOT, relative), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  new Function('module', 'exports', result.outputText)(module, module.exports)
  return module.exports
}

test('historical non-runtime snapshots and 3D calibrations remain intact outside shared adapters', () => {
  const sources = manifest.files.filter(file => file.path.startsWith('src/'))
  assert(sources.length >= 115)
  // Keep the historical baseline intact. These paths are now shared source,
  // imports/adapters for shared source, or types re-exported from core.
  const sharedUiPaths = new Set([
    'src/App.tsx', 'src/types.ts', 'src/index.css', 'src/styles/mobile.css',
    'src/config/maps.ts', 'src/config/gameDataPlatform.ts', 'src/main.tsx', 'src/mode-config-main.tsx',
    'src/components/Toolbar.tsx', 'src/components/ToolbarSelect.tsx', 'src/components/DrawBar.tsx',
    'src/components/LeftPanel.tsx', 'src/components/PanelScrollBody.tsx',
    'src/components/ShortcutHelp.tsx', 'src/components/icons.tsx',
    'src/utils/rangeStyle.ts', 'src/utils/overlayScrollbar.ts',
    'src/components/WargamePanel.tsx', 'src/components/PointPanel.tsx', 'src/components/PointMarkers.tsx',
    'src/config/customVehicles.ts', 'src/utils/objectiveStates.ts',
    'src/components/LayerManager.tsx', 'src/components/MapView.tsx',
    'src/utils/storage.ts', 'src/components/TacticalBoardModal.tsx',
    'src/components/ModeConfigWorkbench.tsx', 'src/components/ModeConfigLayer.tsx',
    'src/components/ModeConfigEditor.tsx', 'src/components/ModeAssetPalette.tsx', 'src/styles/mode-config-v2.css',
    'src/components/MapPropsLayer.tsx', 'src/utils/modeConfigStorage.ts', 'src/utils/exportTactical.ts',
    'src/components/BuildingLayer.tsx', 'src/components/OperatorLayer.tsx',
    'src/components/TeamLayer.tsx', 'src/components/VehicleLayer.tsx', 'src/config/fieldSupports.ts',
    // Measurement now lives on the shared Leaflet map.
    'src/components/MapMeasureTool.tsx',
  ])
  for (const file of sources) {
    if (sharedUiPaths.has(file.path)) continue
    assertSnapshot(file, true)
    if (!file.adapter) assert.equal(file.sha256, file.integratedSha256, file.path)
  }
  assert.deepEqual(sources.filter(file => file.adapter).map(file => file.path).sort(), ['src/App.tsx', 'src/components/LayerManager.tsx', 'src/components/MapView.tsx', 'src/components/Toolbar.tsx', 'src/main.tsx', 'src/mode-config-main.tsx'].sort())
})

test('archived public assets and native build entry points remain available', () => {
  const originalAssets = manifest.files.filter(file => file.path.startsWith('public/'))
  assert(originalAssets.length > 2500)
  const assets = originalAssets.filter(file => !/^public\/maps\/trench-surfaces-v[12]\//.test(file.path))
  for (const file of assets) assertSnapshot(file, /\.(?:json|svg)$/i.test(file.path))
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  for (const command of ['desktop:dev', 'build:win', 'android:sync', 'android:open']) assert.equal(typeof pkg.scripts[command], 'string')
  assert.match(pkg.scripts['build:win'], /\.\.\/2d run build:win:unified/)
  assert.equal(pkg.devDependencies['electron-builder'],undefined)
  for (const file of ['src-tauri/tauri.unified.conf.json', 'capacitor.config.ts', 'build/icon.ico', 'android/app/build.gradle']) assert(fs.existsSync(path.join(ROOT, '../2d', file)), file)
})

test('3D is per-map; unsupported maps stay in the full 2D view', () => {
  const { resolveMapPresentation, supportsThreeView } = loadModule('src/config/mapSceneRegistry.ts')
  assert.equal(resolveMapPresentation('trench', '2d'), '2d')
  assert.equal(resolveMapPresentation('trench', '3d'), '3d')
  for (const id of ['ascent','flashpoint','stormeye','skyport','ember','brokentrack','fault','colosseum']) {
    assert.equal(supportsThreeView(id), true)
    assert.equal(resolveMapPresentation(id, '3d'), '3d')
    assert.equal(resolveMapPresentation(id, '2d'), '2d')
  }
  for (const id of ['pyramid','umuscanal','aftershock','mogoldtown','unknown']) {
    assert.equal(supportsThreeView(id), false)
    assert.equal(resolveMapPresentation(id, '3d'), '2d')
  }
  const workspace = fs.readFileSync(path.join(ROOT, 'src/components/MapWorkspace.tsx'), 'utf8')
  assert(workspace.includes("if (mode === '3d' && map)") && workspace.includes('supported && scene && scene.map === map'),
    'only the current map can retain a scene, after the user opts into 3D')
  assert(!workspace.includes('<nav'), 'dimension switch belongs to the original toolbar')
  const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8')
  assert.match(app, /from '\.\.\/\.\.\/2d\/src\/App'/)
  assert.match(app, /ViewSwitch: MapViewSwitch/)
  const host = fs.readFileSync(path.join(ROOT, '../2d/src/App.tsx'), 'utf8')
  assert.match(host, /<renderer\.ViewSwitch mapId=\{mapId\} \/>\}\s*<\/Toolbar>/)
  assert.match(workspace, /lazy\(\(\) => import\('\.\/ThreeMapView'\)\)/)
  assert.match(fs.readFileSync(path.join(ROOT,'src/mode-config-main.tsx'),'utf8'), /2d\/src\/mode-config-main/)
})

test('both entries resolve identical runtime data for every map, mode and platform and ship the interior sources', () => {
  const { createConfigLoader } = require('./lib/load-config-module.cjs')
  const load = createConfigLoader(ROOT)
  const data = ['../2d/src', 'src'].map(base => {
    const { MAPS } = load(base+'/config/maps.ts')
    const api = load(base+'/utils/modeConfigStorage.ts')
    return { MAPS, api }
  })
  const [flat, spatial] = data
  assert.equal(flat.MAPS, spatial.MAPS)
  assert.equal(flat.api.buildRuntimeModeData, spatial.api.buildRuntimeModeData)
  const layers = flat.MAPS.flatMap(m => m.interiorOverlays ?? [])
  assert.ok(layers.length >= 17)
  for (const overlay of layers) assert.ok(fs.statSync(path.join(ROOT,'../2d/public',overlay.url)).size > 0)
  globalThis.localStorage = { getItem: () => null, setItem: () => assert.fail('unexpected write') }
  try {
    const stores = data.map(({api}) => api.loadModeConfigStore())
    let groups = 0
    for (const {id} of flat.MAPS) for (const mode of ['attack-defense','winner-takes-all']) for (const platform of ['pc','mobile']) {
      const runtime = data.map(({api},i)=>api.buildRuntimeModeData(stores[i].profiles.find(p=>p.id===mode),platform,id))
      assert.deepEqual(runtime[0],runtime[1],[id,mode,platform].join('/'))
      groups++
    }
    assert.equal(groups,52)
  } finally { delete globalThis.localStorage }
})

test('a newer save cannot be downgraded by migration, autosave, or publishing from an older window', () => {
  const load = require('./lib/load-config-module.cjs').createConfigLoader(ROOT)
  const api = load('src/utils/modeConfigStorage.ts')
  const boards = load('src/utils/storage.ts')
  const values = new Map()
  globalThis.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) }
  try {
    const original = api.loadModeConfigStore()
    const future = { ...original, version:original.version+1, futureData:'keep' }
    const raw = JSON.stringify(future)
    values.set(api.MODE_CONFIG_STORAGE_KEY,raw)
    assert.equal(api.normalizeModeConfigStore(future),null)
    const fallback = api.loadModeConfigStore()
    assert.equal(api.saveModeConfigStore(fallback),false)
    assert.equal(api.publishModeConfigStore(original),false)
    assert.equal(values.get(api.MODE_CONFIG_STORAGE_KEY),raw)
    const newerBoard = JSON.stringify({version:boards.APP_STORAGE_VERSION+1,maps:{custom:{}}})
    values.set(boards.APP_STORAGE_KEY,newerBoard)
    assert.equal(boards.loadState(),null)
    boards.saveState({version:boards.APP_STORAGE_VERSION,maps:{}})
    assert.equal(values.get(boards.APP_STORAGE_KEY),newerBoard)
  } finally { delete globalThis.localStorage }
})

test('legacy experimental data migrates without overwriting or deleting original 2D saves', () => {
  const { migrateLegacy3DStorage } = loadModule('src/utils/migrateLegacy3DStorage.ts')
  const existing = JSON.stringify({ version: 17, maps: { original: {} }, plans: [{ id: 'keep' }] })
  const legacy = JSON.stringify({ version: 17, lastMapId: 'trench', maps: { 'pc:attack-defense:trench': { drawings: { attack: 'legacy' } } }, plans: [{ id: 'legacy' }] })
  const data = new Map([['deltaforce-3d-tactical-map-v1', legacy], ['deltaforce-3d-mode-configs-v1', '{"profiles":[]}'], ['deltaforce-3d-game-data-platform', 'pc']])
  const storage = { getItem: key => data.has(key) ? data.get(key) : null, setItem: (key, value) => data.set(key, value) }
  assert.equal(migrateLegacy3DStorage(storage).length, 3)
  assert.equal(data.get('deltaforce-tactical-map-v1'), legacy)
  assert.equal(data.get('deltaforce-3d-tactical-map-v1'), legacy)
  assert.deepEqual(migrateLegacy3DStorage(storage), [])
  data.set('deltaforce-tactical-map-v1', existing)
  migrateLegacy3DStorage(storage)
  assert.equal(data.get('deltaforce-tactical-map-v1'), existing)
  assert.equal(data.get('deltaforce-3d-tactical-map-v1'), legacy)
  data.delete('deltaforce-mode-configs-v1'); data.set('deltaforce-3d-mode-configs-v1', 'invalid')
  migrateLegacy3DStorage(storage)
  assert.equal(data.has('deltaforce-mode-configs-v1'), false)
})
console.log(`\n${checks.length} unified application checks passed.`)
