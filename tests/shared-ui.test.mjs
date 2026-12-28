import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const ui = path.join(root, 'packages/ui/src')
const core = path.join(root, 'packages/core/src')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')

function renderWithApp(app) {
  const require = createRequire(path.join(root, 'apps', app, 'package.json'))
  const ts = require('typescript')
  const { createElement } = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const cache = new Map()

  function load(stem) {
    const file = ['.tsx', '.ts'].map(ext => stem + ext).find(candidate => fs.existsSync(candidate))
    assert.ok(file && [ui, core].some(directory => file.startsWith(directory + path.sep)),
      `Public UI must not import an application or renderer: ${stem}`)
    if (cache.has(file)) return cache.get(file).exports
    const module = { exports: {} }
    cache.set(file, module)
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    })
    new Function('require', 'module', 'exports', outputText)((id) => {
      if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id))
      assert.match(id, /^react(?:\/jsx-runtime|-dom)?$/, `Unexpected runtime dependency: ${id}`)
      return require(id)
    }, module, module.exports)
    return module.exports
  }

  return {
    createElement,
    render: (name, props, child) => renderToStaticMarkup(createElement(load(path.join(ui, name)).default, props, child)),
  }
}

test('each app uses the same toolbar, layers and styles; only 3D supplies the view switch', () => {
  const source = read(`apps/2d/src/App.tsx`)
  assert.match(source, /import Toolbar from '@deltaforce\/ui\/Toolbar'/)
  assert.match(source, /import LeftPanel from '@deltaforce\/ui\/LeftPanel'/)
  assert.match(source, /<LeftPanel[\s\S]*?<WargamePanel[\s\S]*?<\/LeftPanel>/)
  assert.equal(read(`apps/2d/src/index.css`).trim(), "@import '../../../packages/ui/styles/tactical.css';")
  assert.match(read(`apps/2d/src/styles/mobile.css`), /^@import ['"]\.\.\/\.\.\/\.\.\/\.\.\/packages\/ui\/styles\/mobile\.css['"];$/m)
  assert.doesNotMatch(source, /MapViewSwitch|MapWorkspace|ThreeMapView/)
  const plugin = read('apps/3d/src/App.tsx')
  assert.match(plugin, /from '\.\.\/\.\.\/2d\/src\/App'/)
  assert.match(plugin, /<Workbench renderer=\{renderer\} \/>/)
  assert.match(plugin, /ViewSwitch: MapViewSwitch/)
  assert.match(plugin, /Workspace: MapWorkspace/)
  assert.match(source, /<renderer\.ViewSwitch mapId=\{mapId\} \/>/)
  assert.match(read('apps/3d/src/main.tsx'), /2d\/src\/styles\/mobile\.css/)
})

test('both hosts bind their data and controls to the same simulation panel and objective sidebar', () => {
  const source = read(`apps/2d/src/App.tsx`)
  const adapter = read(`apps/2d/src/components/WargamePanel.tsx`)
  assert.match(source, /import PointPanel from '@deltaforce\/ui\/PointPanel'/)
  assert.match(source, /applyTacticalRoundAction\(state, tacticalRoundStageId/)
  assert.match(source, /battleContextForStageChange\(currentWargame\.battleContext/)
  assert.match(adapter, /from '@deltaforce\/ui\/WargamePanel'/)
  assert.match(adapter, /<SharedWargamePanel \{\.\.\.props\} bindings=\{bindings\}/)
  assert.match(adapter, /platform\.downloadText\(filename, html, 'text\/html'\)/)
})

test('both flattened renderers forward final drawing and group moves to scoped shared editing', () => {
  const host = read(`apps/2d/src/App.tsx`)
  const view = read(`apps/2d/src/components/MapView.tsx`)
  const layers = read(`apps/2d/src/components/LayerManager.tsx`)
  assert.match(host, /import useTacticalEditing, .* from '@deltaforce\/ui\/useTacticalEditing'/)
  assert.match(host, /useTacticalEditing\(activeTacticalContextKey, tacticalRoundStageId, view,/)
  assert.match(host, /onCommitSelectionMove=\{handleCommitSelectionMove\}/)
  assert.match(host, /onCommitDraw=\{handleCommitDraw\}/)
  assert.match(view, /onCommitSelectionMove=\{onCommitSelectionMove\}/)
  assert.match(view, /onCommitDraw=\{onCommitDraw\}/)
  assert.match(layers, /commit: onCommitSelectionMoveRef\.current/)
  assert.doesNotMatch(layers, /onMoveVehiclesRef|onMoveOperatorsRef|onMoveTeamsRef/)
  assert.match(read('apps/3d/src/components/MapView.tsx'), /2d\/src\/components\/MapView'/)
  const workspace = read('apps/3d/src/components/MapWorkspace.tsx')
  assert.match(workspace, /<FlatMapView \{\.\.\.props\} config=\{config\} presentation=\{mode\}/)
})

test('shared point sidebar displays current ownership and treats later points as defending', () => {
  const { render } = renderWithApp('3d')
  const stages = [
    { id: 'S1', label: '当前阶段', points: [{ name: '据点C2', note: '当前点' }] },
    { id: 'S2', label: '后续阶段', points: [{ name: '据点C2', note: '未来点' }] },
  ]
  const markup = render('PointPanel', {
    stages, capturedStageIndex: 0, view: 'attack', selectedName: null, selectedStageId: null,
    open: true, onToggle: () => {}, onSelectStage: () => {}, onSelect: () => {}, onResetProgress: () => {},
    battleContext: {
      objectiveStates: {
        '[\"S1\",\"据点C2\"]': { owner: 'neutral', capturingSide: 'attack', progress: 40 },
        '[\"S2\",\"据点C2\"]': { owner: 'attack', capturingSide: null, progress: 100 },
      },
    },
  })
  assert.match(markup, /aria-current="step"/)
  assert.match(markup, /中立 · 40%[\s\S]*?当前点/)
  assert.match(markup, /敌方[\s\S]*?未来点/)
})

const noop = () => {}
const draw = { color: '#52c41a', weight: 3, dash: 'solid', arrowStyle: 'solid', arrowSize: 12,
  curve: 'straight', curveAmount: 50, fillColor: '#52c41a', fillEnabled: false, eraserSize: 24, eraserMode: 'stroke' }
const toolbar = {
  maps: [{ id: 'trench', name: '堑壕战' }], mapId: 'trench', onMapId: noop, interaction: 'standard',
  gameDataPlatform: 'pc', onGameDataPlatform: noop, gameModeName: '攻防模式', gameModeOptions: [],
  onGameMode: noop, onOpenModeEditor: noop, view: 'attack', onView: noop, onFullscreen: noop,
  tool: 'pan', onTool: noop, draw, onDrawChange: noop, dirty: false,
  canUndo: false, onUndo: noop, canRedo: false, onRedo: noop, canDeleteSel: false, onDeleteSelected: noop,
  onClearDraw: noop, onClearVehicles: noop, onClearAll: noop, onOpenTactical: noop,
}

test('both app React instances render the common toolbar with their own map data and optional controls', () => {
  const flat = renderWithApp('2d').render('Toolbar', toolbar)
  assert.match(flat, /堑壕战/)
  assert.match(flat, /查看快捷键/)
  assert.match(flat, /绘制工具栏/)
  assert.equal((flat.match(/data-open-mode-editor/g) ?? []).length, 1)
  assert.match(flat, /data-open-mode-editor="true" aria-label="地图编辑器"/)
  assert.doesNotMatch(flat, /配置模式…/)
  assert.doesNotMatch(flat, /data-view-switch/)

  const spatial = renderWithApp('3d')
  const viewSwitch = spatial.createElement('button', { 'data-view-switch': true }, '3D')
  const withSwitch = spatial.render('Toolbar', { ...toolbar, maps: [{ id: 'ember', name: '烬区' }], mapId: 'ember' }, viewSwitch)
  assert.match(withSwitch, /烬区/)
  assert.equal((withSwitch.match(/data-open-mode-editor/g) ?? []).length, 1)
  assert.doesNotMatch(withSwitch, /堑壕战/)
  assert.match(withSwitch, /data-view-switch[^>]*>3D<\/button>[\s\S]*?绘制工具栏/)
  assert.doesNotMatch(spatial.render('Toolbar', { ...toolbar, cinematicInitiallyCollapsed: true }, viewSwitch), /data-view-switch/)
})

test('both map editors use the shared toolbar controls, overlay scrollbars and stylesheet', () => {
  assert.match(read('apps/3d/src/components/ModeConfigWorkbench.tsx'), /2d\/src\/components\/ModeConfigWorkbench'/)
  assert.match(read('apps/3d/src/mode-config-main.tsx'), /2d\/src\/mode-config-main'/)
  const workbench = read(`apps/2d/src/components/ModeConfigWorkbench.tsx`)
  assert.match(workbench, /<WorkspaceLogo \/>/)
  assert.match(workbench, /<FactionViewControl view=\{view\} onView=\{setView\} \/>/)
  assert.match(workbench, /返回战术地图/)
  assert.match(workbench, /floating menu="editor-stage"/)
  assert.equal(read(`apps/2d/src/styles/mode-config-v2.css`).trim(), "@import '../../../../packages/ui/styles/editor.css';")
  for (const panel of ['ModeAssetPalette', 'ModeConfigEditor']) {
    assert.match(read(`apps/2d/src/components/${panel}.tsx`), /<PanelScrollBody[^>]+className="mode-editor-scroll"/)
  }
})

test('common sidebar renders the official layers plus only the controls supplied by its host', () => {
  const previousWindow = globalThis.window
  globalThis.window = { innerWidth: 1440 }
  try {
    const flat = renderWithApp('2d')
    const child = flat.createElement('div', null, '推演内容')
    const extra = flat.createElement('label', null, 'C区室内图')
    const layers = Object.fromEntries(['props', 'points', 'pointsLabels', 'pointAnnotations', 'pointsCapture',
      'pointsFrontline', 'spawns', 'spawnAnnotations', 'zones', 'vehicleRefresh'].map(key => [key, true]))
    const props = {
      open: true, onToggle: noop, width: 300, onWidthChange: noop, layers, onLayerChange: noop,
      vehicleRefreshAvailable: false, propVis: {}, onPropVisChange: noop, mapMarkerScale: 0.9, onMapMarkerScaleChange: noop,
      sections: { layers: true, props: true, points: true, wargame: true }, onSectionChange: noop,
    }
    const base = flat.render('LeftPanel', props, child)
    assert.match(base, /空中载具补给站/)
    assert.match(base, /据点文字注释/)
    assert.match(base, /推演内容/)
    assert.doesNotMatch(base, /载具刷新|C区室内图/)
    const extended = flat.render('LeftPanel', { ...props, vehicleRefreshAvailable: true, layerExtensions: extra }, child)
    assert.match(extended, /载具刷新[\s\S]*C区室内图[\s\S]*地图图标大小/)
    assert.match(flat.render('LeftPanel', { ...props, open: false }, child), /展开战术面板/)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
