// 载具说明只走用户备注；来源元数据不再生成单独的技术说明区。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const load = createConfigLoader()
const read = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8')
function component(file, dependencies) {
  const module = { exports: {} }
  const code = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => {
      if (name === '../utils/markerDom' || name === '../utils/publicPath') return load(`src/${name.slice(3)}.ts`)
      return dependencies[name] ?? require(name)
    },
  }, { filename: file })
  return module.exports.default
}

const passChildren = ({ children }) => children
const platform = { kind: 'web' }
const VehicleRefreshLayer = component('src/components/VehicleRefreshLayer.tsx', {
  'react-leaflet': { Marker: passChildren, Popup: passChildren, Tooltip: passChildren },
  leaflet: { divIcon: (options) => options },
  '../platform': { platform },
  '../utils/vehicleRefreshRules': load('src/utils/vehicleRefreshRules.ts'),
  '../utils/vehicleRefreshRuntime': load('src/utils/vehicleRefreshRuntime.ts'),
})
const DeployBar = component('src/components/DeployBar.tsx', {
  '../config/deployVehicles': load('src/config/deployVehicles.ts'),
  '../utils/deployVehicleCounts': load('src/utils/deployVehicleCounts.ts'),
})
const MapPropsLayer = component('src/components/MapPropsLayer.tsx', {
  'react-leaflet': { Marker: ({ children, icon, position }) => React.createElement('i', { 'data-map-prop': true, 'data-icon': icon.html, 'data-alt': position[2] }, children), Tooltip: passChildren,
    Polyline: () => React.createElement('b', { 'data-zipline-connection': true }) },
  leaflet: { divIcon: (options) => options },
  '../config/pointsStages': { MAP_PROPS: {} },
  '../config/points': { POINT_ICON_BASE: '/icons/map-props' },
  '../config/mapPropTheme': load('src/config/mapPropTheme.ts'),
  '../utils/mapZiplines': load('src/utils/mapZiplines.ts'),
  '../utils/airSupply': load('src/utils/airSupply.ts'),
  '../platform': { platform },
})
test('Derail B shows both fixed guns in both views, including existing saves, without re-adding removed guns', () => {
  const api = load('src/utils/modeConfigStorage.ts')
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: () => null }
  try {
    const store = api.normalizeModeConfigStore(api.loadModeConfigStore())
    for (const profile of store.profiles) for (const gameDataPlatform of ['pc','mobile']) {
      const config = profile.platformMaps[gameDataPlatform].brokentrack
      const guns = () => api.buildRuntimeModeData(profile,gameDataPlatform,'brokentrack').map.props.filter(p => p.icon==='q_afp')
      const render = (presentation, stageId, propVis={}) => renderToStaticMarkup(React.createElement(MapPropsLayer, {
        mapId:'brokentrack',gameModeId:profile.id,gameDataPlatform,presentation,stageId,
        visible:true,interactive:true,propsOverride:guns(),propVis,
      }))
      for (const stage of ['S1','S2']) {
        const flat = render('2d',stage), spatial = render('3d',stage)
        assert.equal((flat.match(/岸防炮/g) ?? []).length,2)
        assert.doesNotMatch(flat,/data-alt=/)
        assert.equal((spatial.match(/岸防炮/g) ?? []).length,2)
        assert.match(spatial,/data-alt="23\.528/)
        assert.match(spatial,/data-alt="31\.377/)
        assert.equal(render('3d',stage,{岸防炮:false}),'')
      }
      assert.equal(guns().filter(p=>p.stage==='S3').length,1)
      const first = config.props.find(p=>p.icon==='q_afp' && p.stageId==='S1')
      first.stageId='S4'
      assert.equal((render('3d','S2').match(/岸防炮/g) ?? []).length,1)
      config.props = config.props.filter(p => p.icon!=='q_afp' || p.stageId!=='S2')
      assert.equal(render('3d','S2'),'')
    }
  } finally {
    if (previous===undefined) delete globalThis.localStorage
    else globalThis.localStorage=previous
  }
})
test('Post-event facilities appear only in S4 while shared facilities remain visible in every phase', () => {
  const propsOverride = load('src/config/skyportPcHotfixData.json').attackDefense.props.filter((prop) => prop.name === '滑索')
  const render = (stageId, presentation = '2d') => renderToStaticMarkup(React.createElement(MapPropsLayer, {
    mapId: 'skyport', gameDataPlatform: 'pc', gameModeId: 'attack-defense', presentation,
    visible: true, propVis: {}, interactive: true, propsOverride, stageId,
  }))
  // Each of the two span ziplines also has a central icon in addition to its endpoints.
  assert.equal((render('S3').match(/data-map-prop=/g) ?? []).length, 19)
  assert.equal((render('S4').match(/data-map-prop=/g) ?? []).length, 25)
  assert.equal((render('S1').match(/data-map-prop=/g) ?? []).length, 19)
  assert.equal((render('S3').match(/data-zipline-connection=/g) ?? []).length, 2)
  assert.equal((render('S4').match(/⊥/g) ?? []).length, 19)
  assert.doesNotMatch(render('S3'), /滑索 · S4/)
  assert.equal((render('S3', '3d').match(/data-zipline-connection=/g) ?? []).length, 15)
  const event3d = render('S4', '3d')
  assert.equal((event3d.match(/data-zipline-connection=/g) ?? []).length, 21)
  assert.equal((event3d.match(/世界高度：/g) ?? []).length, 42)
  assert.match(event3d, /两端高度：207\.2 米 \/ 12\.5 米/)
})
const ember = load('src/config/winnerTakesAllOfficial.json').maps.ember
const noop = () => {}
const rule = { ...structuredClone(ember.vehicleRefreshRules[0]), note: '' }
const base = {
  points: structuredClone(ember.vehicleRefreshPoints), rules: [rule],
  stages: [{ id: 'S1', points: [{ name: 'A' }] }, { id: 'S2', points: [{ name: 'B1' }] }],
  currentStageIndex: 0, usedRuleIds: [], deployedRuleIds: [], visible: true, interactive: true,
  context: { tickets: { attack: null, defense: null }, matchTimeSeconds: null, objectiveStates: {}, objectiveCountdowns: {}, mapEvents: [] },
  onDeploy: noop, onRestore: noop, onLocateVehicle: noop,
}
const renderRefresh = (props = {}) => renderToStaticMarkup(React.createElement(VehicleRefreshLayer, { ...base, ...props }))
const assertNoTechnicalBlock = (html) => {
  assert.doesNotMatch(html, /<details|<summary|vehicle-spawner-details|本配置(?:非)?单次使用|总次数待核实|SelfInfo|Template4|Template5/)
}

for (const kind of ['web', 'android']) {
  test(`${kind}: refresh card preserves notes and conditions without exposing source metadata`, () => {
    platform.kind = kind
    const rules = [{ ...rule, note: '桥边刷新\n等待队友 <集合>' }]
    const original = structuredClone(rules)
    const html = renderRefresh({ rules })
    assertNoTechnicalBlock(html)
    assert.match(html, /<p class="note">桥边刷新\n等待队友 &lt;集合&gt;<\/p>/)
    assert.match(html, /130 兵力/)
    assert.match(html, /尚未设置进攻方兵力/)
    assert.match(html, /忽略条件部署/)
    assert.deepEqual(rules, original)
  })
}

test('empty notes leave no extra note block; source details are not copied into notes', () => {
  const html = renderRefresh()
  assertNoTechnicalBlock(html)
  assert.doesNotMatch(html, /class="note"/)
  assert.equal(rule.note, '')
  assert.ok(rule.clientSpawner)
})

test('deployment availability, restore actions and stage filtering remain unchanged', () => {
  const eligible = renderRefresh({ context: { ...base.context, tickets: { attack: 100, defense: null } } })
  assert.match(eligible, /部署为载具兵棋/)
  assert.doesNotMatch(eligible, /忽略条件部署/)
  const used = renderRefresh({ usedRuleIds: [rule.uid], deployedRuleIds: [rule.uid] })
  assert.match(used, /本轮已部署/)
  assert.match(used, /定位兵棋/)
  assert.match(used, /复原刷新规则/)
  assert.equal(renderRefresh({ currentStageIndex: 1 }), '')
  assert.equal(renderRefresh({ visible: false }), '')
})

test('respawn deployment cards also remove the technical block without hiding CD uncertainty or notes', () => {
  const vehicle = { ...structuredClone(ember.deploy.S1.attack[0]), spawnUid: 'test-spawn', note: '可由队友部署' }
  const html = renderToStaticMarkup(React.createElement(DeployBar, {
    mapId: 'ember', view: 'attack',
    target: { uid: 'test-spawn', stageId: 'S1', side: 'attack', pos: [0, 0], baseName: '测试复活点' },
    deployByStage: { S1: { attack: [vehicle], defense: [] } },
    onClose: noop, onDeploy: noop,
  }))
  assertNoTechnicalBlock(html)
  assert.doesNotMatch(html, /has-spawner-info/)
  assert.match(html, /CD待核实/)
  assert.match(html, /可由队友部署/)
  assert.match(html, new RegExp(`>可部署:${vehicle.num}<`))
  assert.doesNotMatch(html, /同时可部署/)
  assert.match(html, /class="deploy-card-btn"/)
})

test('PC winner Ember S1 ATV shows repeat deployment, including on reload, without changing other sources or manual counts', () => {
  const api = load('src/utils/modeConfigStorage.ts')
  const previous = globalThis.localStorage
  let store
  try {
    globalThis.localStorage = { getItem: () => null }
    store = api.normalizeModeConfigStore(JSON.parse(JSON.stringify(api.loadModeConfigStore())))
  } finally {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
  const getAtv = (mode, platform) => {
    const profile = store.profiles.find((p) => p.id === mode)
    return api.buildRuntimeModeData(profile, platform, 'ember').map.deploy.S1.attack.find((v) => v.icon === 'atvqdxc')
  }
  const render = (v) => renderToStaticMarkup(React.createElement(DeployBar, {
    mapId: 'ember', view: 'attack',
    target: { uid: v.spawnUid, stageId: 'S1', side: 'attack', pos: [0, 0], baseName: v.note },
    deployByStage: { S1: { attack: [v], defense: [] } }, onClose: noop, onDeploy: noop,
  }))
  const atv = getAtv('winner-takes-all', 'pc')
  const html = render(atv)
  assert.match(html, /南侧小路/)
  assert.match(html, />部署次数:可重复</)
  assert.match(html, />15s</)
  assert.match(html, />可部署:2</)
  assert.doesNotMatch(html, /待确认|待核实|无限/)
  assert.match(render({ ...atv, deployCountKnown: true, deployCount: 3 }), />部署次数:3</)
  assert.match(render(getAtv('attack-defense', 'pc')), />部署次数:待确认</)
  for (const mode of ['winner-takes-all', 'attack-defense']) {
    const mobile = getAtv(mode, 'mobile')
    const markup = render(mobile)
    assert.match(markup, />部署次数:未限次</)
    assert.match(markup, /仍受冷却和全局规则约束/)
    assert.match(render({ ...mobile, deployCount: 3, deployCountKnown: true }), />部署次数:3</)
  }
})

test('Ascent PC winner S1 cards distinguish the four AA deployments from the repeatable LOSV', () => {
  const entries = load('src/config/ascentPcWinnerDeployData.json').deployments
    .filter(e => e.stageId === 'S1' && e.side === 'defense').map(e => e.vehicle)
  const html = renderToStaticMarkup(React.createElement(DeployBar, {
    mapId: 'ascent', view: 'defense',
    target: { uid: entries[0].spawnUid, stageId: 'S1', side: 'defense', pos: [0, 0], baseName: '临时营地' },
    deployByStage: { S1: { attack: [], defense: entries } }, onClose: noop, onDeploy: noop,
  }))
  assert.match(html, />部署次数:4</)
  assert.match(html, /包含首次部署，之后还可部署 3 次/)
  assert.match(html, />部署次数:可重复</)
  assert.doesNotMatch(html, /待确认|待核实|无限/)
})

test('all 13 Flashpoint deployment cards use confirmed CD and distinguish the scout limit from repeatable ATVs', () => {
  const snapshot = load('src/config/flashpointPcWinnerData.json')
  for (const d of snapshot.deployments) {
    const vehicle = { ...structuredClone(d.vehicle), note: '保留部署说明' }
    const render = (v) => renderToStaticMarkup(React.createElement(DeployBar, {
      mapId: 'flashpoint', view: 'attack',
      target: { uid: d.spawnUid, stageId: d.stageId, side: d.side, pos: [0, 0], baseName: '测试复活点' },
      deployByStage: { [d.stageId]: { attack: d.side === 'attack' ? [v] : [], defense: d.side === 'defense' ? [v] : [] } },
      onClose: noop, onDeploy: noop,
    }))
    const html = render(vehicle)
    assert.match(html, new RegExp(`>${d.vehicle.clientSpawner.templateVehicleCd}s<`))
    assert.match(html, new RegExp(`>部署次数:${vehicle.icon === 'atvqdxc' ? '可重复' : d.deploymentLimit.value}<`))
    assert.doesNotMatch(html, /CD待核实|公共模板尚未解析/)
    assert.match(html, /保留部署说明/)
    assertNoTechnicalBlock(html)
    assert.match(render({ ...vehicle, cooldownKnown: false }), /CD待核实/)
  }
})

test('Stormeye base cards show stage quotas and cooldowns without moving conditional vehicles into base menus', () => {
  const { deployments } = load('src/config/stormeyePcWinnerData.json')
  const cds = { mtt: 15, f45azdj: 100, sxzjc: 90, aakfc: 90, qxtk: 150, lstjp: 150, ucb9597: 150 }
  for (const { stageId, side, spawnUid, vehicle } of deployments) {
    const html = renderToStaticMarkup(React.createElement(DeployBar, {
      mapId: 'stormeye', view: side,
      target: { uid: spawnUid, stageId, side, pos: [0, 0], baseName: '基地' },
      deployByStage: { [stageId]: { [side]: [{ ...vehicle, spawnUid }] } }, onClose: noop, onDeploy: noop,
    }))
    const count = ['f45azdj', 'mtt'].includes(vehicle.icon) ? '可重复' : stageId === 'S1' ? 3 : stageId === 'S2' ? 2 : 1
    assert.match(html, new RegExp(`>部署次数:${count}<`))
    assert.match(html, new RegExp(`>可部署:${vehicle.icon === 'mtt' ? 2 : 1}<`))
    assert.match(html, new RegExp(`>${cds[vehicle.icon]}s<`))
    assert.doesNotMatch(html, /山猫|待确认|待核实|无限/)
  }
})

test('editor retains the existing note field and note display, without a second source summary', () => {
  const editor = read('src/components/ModeConfigEditor.tsx')
  const formPath = '../../packages/ui/src/ModeRefreshRuleEditor.tsx'
  const form = read(formPath)
  assert.doesNotMatch(editor + form, /VehicleSpawnerDetails|vehicleSpawnerSummary|vehicleSpawnerDetails/)
  assert.match(editor, /<ModeRefreshRuleEditor\b/)
  assert.match(form, /<textarea[^>]*value=\{draft\.note\}[^>]*onChange=\{\(event\) => update\(\{ note: event\.target\.value \}\)\}/s)
  const ModeRefreshRuleEditor = component(formPath, {
    '../../core/src/mode-map-authoring': load('../../packages/core/src/mode-map-authoring.ts'),
  })
  const html = renderToStaticMarkup(React.createElement(ModeRefreshRuleEditor, {
    mapName: '烬区', stageId: 'S1', stages: [{ id: 'S1', points: ['A'] }],
    vehicles: [rule.vehicle], rules: [rule], onSave: noop, onUnlock: noop,
  }))
  assert.match(html, /<span>备注<\/span><textarea\b/)
  assertNoTechnicalBlock(html)
  assert.match(editor, /rule\.note \?/)
  assert.match(read('../../packages/ui/styles/tactical.css'), /section > p\.note \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;/)
})
