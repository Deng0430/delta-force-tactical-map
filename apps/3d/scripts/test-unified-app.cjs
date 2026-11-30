const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const ts = require('typescript')
const ROOT = path.resolve(__dirname, '..')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/2d-base-manifest.json'), 'utf8'))
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
function assertSnapshot(file, text = false) {
  const data = fs.readFileSync(path.join(ROOT, file.path))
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

test('the 3D base retains unchanged sources outside the explicit shared adapters and release updates', () => {
  const sources = manifest.files.filter(file => file.path.startsWith('src/'))
  assert(sources.length >= 115)
  // Keep the historical baseline intact. These paths are now shared source,
  // imports/adapters for shared source, or types re-exported from core.
  const sharedUiPaths = new Set([
    'src/App.tsx', 'src/types.ts', 'src/index.css', 'src/styles/mobile.css',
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
  ])
  for (const file of sources) {
    if (sharedUiPaths.has(file.path)) continue
    assertSnapshot(file, true)
    if (!file.adapter) assert.equal(file.sha256, file.integratedSha256, file.path)
  }
  assert.deepEqual(sources.filter(file => file.adapter).map(file => file.path).sort(), ['src/App.tsx', 'src/components/LayerManager.tsx', 'src/components/MapView.tsx', 'src/components/Toolbar.tsx', 'src/main.tsx', 'src/mode-config-main.tsx'].sort())
})

test('runtime map/icon assets and native build entry points are available without retired packs', () => {
  const originalAssets = manifest.files.filter(file => file.path.startsWith('public/'))
  assert(originalAssets.length > 2500)
  const assets = originalAssets.filter(file => !/^public\/maps\/trench-surfaces-v[12]\//.test(file.path))
  for (const file of assets) assertSnapshot(file, /\.(?:json|svg)$/i.test(file.path))
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  for (const command of ['electron:dev', 'build:win', 'android:add', 'android:sync', 'android:open']) assert.equal(typeof pkg.scripts[command], 'string')
  for (const file of ['electron/main.cjs', 'electron-builder.yml', 'capacitor.config.ts', 'build/icon.ico', 'android/app/build.gradle']) assert(fs.existsSync(path.join(ROOT, file)), file)
})

test('3D is an optional Trench capability; unsupported maps stay in the full 2D view', () => {
  const { resolveMapPresentation, supportsThreeView } = loadModule('src/config/mapSceneRegistry.ts')
  assert.equal(resolveMapPresentation('trench', '2d'), '2d')
  assert.equal(resolveMapPresentation('trench', '3d'), '3d')
  for (const id of ['ascent', 'ember', 'skyport', 'unknown']) { assert.equal(supportsThreeView(id), false); assert.equal(resolveMapPresentation(id, '3d'), '2d') }
  const workspace = fs.readFileSync(path.join(ROOT, 'src/components/MapWorkspace.tsx'), 'utf8')
  assert(workspace.includes("supported && (hasOpenedThree || mode === '3d')"), '3D must load only after opting in')
  assert(!workspace.includes('<nav'), 'dimension switch belongs to the original toolbar')
  const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8')
  assert.match(app, /import Toolbar from '@deltaforce\/ui\/Toolbar'/)
  assert.match(app, /<MapViewSwitch mapId=\{mapId\} \/>\s*<\/Toolbar>/)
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
