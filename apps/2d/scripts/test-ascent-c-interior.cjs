const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const test = require('node:test')
const ts = require('typescript')
const vm = require('node:vm')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const root = path.resolve(__dirname, '..')
const load = createConfigLoader(root)
const { MAP_BY_ID } = load('src/config/maps.ts')
const { mapConfigForStage } = load('src/config/stageBasemaps.ts')
const { localMapTileUrls } = load('src/utils/mapTiles.ts')
const overlay = MAP_BY_ID.ascent.interiorOverlays[0]
const d2Overlay = MAP_BY_ID.ascent.interiorOverlays.find((item) => item.id === 'ascent-d2-interior')
const manifest = JSON.parse(fs.readFileSync('public/maps/ascent-c-interior-v1/manifest.json', 'utf8'))

test('the approved Ascent C and D2 plans are registered in all platforms and stages', () => {
  assert.equal(overlay.label, 'C区室内图')
  assert.equal(manifest.imageGenerationUsed, false)
  const bytes = fs.readFileSync(path.join(root, 'public', overlay.url))
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.assetSha256)
  assert.equal(manifest.bakedObjectiveLabels, false)
  assert.equal(manifest.bakedCaptureAreas, false)
  assert.ok(manifest.transparentBackgroundPixels > 0)
  const [xmin, xmax, ymin, ymax] = manifest.worldBoundsBlenderMeters
  const expected = [[(989.0815625 - xmax) / 7.8125, (ymin - 902.4371875) / 7.8125],
    [(989.0815625 - xmin) / 7.8125, (ymax - 902.4371875) / 7.8125]]
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) assert.ok(Math.abs(expected[i][j] - overlay.bounds[i][j]) < 1e-10)
  assert.equal(overlay.stageId, undefined)
  assert.equal(d2Overlay.stageId, undefined)
  for (const platform of ['pc', 'mobile']) for (const stage of ['S1', 'S2', 'S3', 'S4', 'S5', 'custom']) {
    const overlays = mapConfigForStage(MAP_BY_ID.ascent, stage, platform).interiorOverlays
    assert.equal(overlays[0], overlay)
    assert.equal(overlays[1], d2Overlay)
  }
  assert.equal(MAP_BY_ID.ember.interiorOverlays, undefined)
})

test('the D2 asset is transparent and uses the same coordinate calibration as C', () => {
  const d2Manifest = JSON.parse(fs.readFileSync('public/maps/ascent-d2-interior-v1/manifest.json', 'utf8'))
  const bytes = fs.readFileSync(path.join(root, 'public', d2Overlay.url))
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), d2Manifest.assetSha256)
  assert.deepEqual(d2Manifest.coordinateTransform, manifest.coordinateTransform)
  assert.ok(d2Manifest.transparentBackgroundPixels > 0)
  assert.equal(d2Manifest.bakedObjectiveLabels, false)
  assert.equal(d2Manifest.bakedCaptureAreas, false)
  assert.equal(d2Manifest.stageId, undefined)
  const { worldXAtLatZeroMeters: x0, worldYAtLngZeroMeters: y0, metersPerMapUnit } = manifest.coordinateTransform
  const [xmin, xmax, ymin, ymax] = d2Manifest.worldBoundsBlenderMeters
  const expected = [[(x0 - xmax) / metersPerMapUnit, (ymin - y0) / metersPerMapUnit],
    [(x0 - xmin) / metersPerMapUnit, (ymax - y0) / metersPerMapUnit]]
  assert.deepEqual(d2Overlay.bounds, expected)
  assert.equal(d2Manifest.imageSize[0] / (ymax - ymin), d2Manifest.imageSize[1] / (xmax - xmin))
})

function collector(failOverlay = false) {
  const source = fs.readFileSync('src/utils/exportTactical.ts', 'utf8')
  const ast = ts.createSourceFile('exportTactical.ts', source, ts.ScriptTarget.Latest, true)
  const fn = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'collectImages')
  const code = ts.transpileModule(`${fn.getText(ast)}\nmodule.exports = collectImages`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const requested = []
  const context = { module: { exports: {} }, localMapTileUrls,
    fetch: async (url) => { requested.push(url); return { ok: !(failOverlay && url === overlay.url), blob: async () => ({}) } },
    FileReader: class { readAsDataURL() { this.result = 'data:image/webp;base64,asset'; this.onload() } },
  }
  vm.runInNewContext(code, context)
  return { collect: context.module.exports, requested }
}

test('offline export follows the indoor visibility switch in current and all-stage boards', async () => {
  const base = { config: MAP_BY_ID.ascent, stages: [], capturedStageIndex: 0, vehicles: [], operators: [], buildings: [], showProps: false }
  for (const stageMode of ['current', 'all']) for (const showInteriors of [true, false]) {
    const { collect, requested } = collector()
    const images = await collect({ ...base, stageMode, showInteriors })
    for (const item of [overlay, d2Overlay]) {
      assert.equal(requested.includes(item.url), showInteriors)
      assert.equal(Boolean(images[item.url]), showInteriors)
    }
    assert.equal(requested.length, localMapTileUrls(base.config).length + (showInteriors ? 2 : 0))
  }
  await assert.rejects(collector(true).collect({ ...base, stageMode: 'current', showInteriors: true }), /室内图读取失败/)
})

test('offline export loads D2 across stages and respects each child switch', async () => {
  const stages = ['S4', 'S5'].map((id) => ({ id, points: [], attackSpawns: [], defenseSpawns: [] }))
  const base = { config: MAP_BY_ID.ascent, stages, vehicles: [], operators: [], buildings: [], showProps: false }
  const cases = [
    { stageMode: 'current', capturedStageIndex: 0, expected: [overlay, d2Overlay] },
    { stageMode: 'current', capturedStageIndex: 1, expected: [overlay, d2Overlay] },
    { stageMode: 'overview', capturedStageIndex: 0, expected: [overlay, d2Overlay] },
    { stageMode: 'all', capturedStageIndex: 0, expected: [overlay, d2Overlay] },
    { stageMode: 'all', capturedStageIndex: 1, interiorVis: { [overlay.id]: false }, expected: [d2Overlay] },
    { stageMode: 'all', capturedStageIndex: 1, interiorVis: { [d2Overlay.id]: false }, expected: [overlay] },
    { stageMode: 'all', capturedStageIndex: 1, showInteriors: false, expected: [] },
  ]
  for (const { expected, ...options } of cases) {
    const { collect, requested } = collector()
    const images = await collect({ ...base, ...options })
    for (const item of [overlay, d2Overlay]) {
      assert.equal(requested.includes(item.url), expected.includes(item))
      assert.equal(Boolean(images[item.url]), expected.includes(item))
    }
  }
})

test('indoor layers stay available across stages and respect child switches', async () => {
  const cases = [
    {
      mapId: 'brokentrack',
      ids: ['b-under-bridge', 'c1-ground', 'c2-ground', 'c1-level2', 'c1-high-walkway', 'c2-upper'],
      visible: [true, true, true, false, false, false],
    },
    {
      mapId: 'flashpoint',
      ids: ['a-hotel', 'b2', 'c1', 'c2', 'c12-level2'],
      visible: [true, true, true, true, false],
    },
    {
      mapId: 'stormeye',
      ids: ['d1-d2', 'c-driveway-water', 'd1-upper', 'd2-underpass'],
      visible: [true, true, false, false],
    },
  ]
  const stages = ['S1', 'S2', 'S3', 'S4', 'S5', 'custom'].map((id) => ({ id, points: [], attackSpawns: [], defenseSpawns: [] }))
  for (const { mapId, ids, visible } of cases) {
    const config = MAP_BY_ID[mapId]
    const overlays = config.interiorOverlays
    const { overlays: assets } = JSON.parse(fs.readFileSync(`public/maps/${mapId}-interior-v1/manifest.json`, 'utf8'))
    assert.deepEqual(Array.from(overlays, (item) => item.id), ids.map((id) => `${mapId}-${id}`))
    assert.equal(assets.length, overlays.length)
    for (const item of overlays) {
      const asset = assets.find(({ id }) => id === item.id)
      const bytes = fs.readFileSync(path.join(root, 'public', item.url))
      assert.equal(item.stageId, undefined)
      assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), asset.assetSha256)
      assert.deepEqual(JSON.parse(JSON.stringify(item.bounds)), asset.bounds)
      assert.ok(asset.transparentBackgroundPixels > 0)
    }

    const base = { config, stages, vehicles: [], operators: [], buildings: [], showProps: false, stageMode: 'current' }
    const childSwitches = Object.fromEntries(overlays.map((item, index) => [item.id, !visible[index]]))
    for (let capturedStageIndex = 0; capturedStageIndex < stages.length; capturedStageIndex++) {
      for (const platform of ['pc', 'mobile']) {
        assert.equal(mapConfigForStage(config, stages[capturedStageIndex].id, platform).interiorOverlays, overlays)
      }
      const defaults = await collector().collect({ ...base, capturedStageIndex })
      assert.deepEqual(Array.from(overlays, (item) => Boolean(defaults[item.url])), visible)
      const switched = await collector().collect({ ...base, capturedStageIndex, interiorVis: childSwitches })
      assert.deepEqual(Array.from(overlays, (item) => Boolean(switched[item.url])), visible.map((value) => !value))
    }
  }
})

test('shared HTML uses the embedded indoor image below tactical layers', () => {
  const source = fs.readFileSync('src/utils/exportTactical.ts', 'utf8')
  const start = source.indexOf('const cfg = D.config;')
  const end = source.indexOf('/* ---------- 绘制箭头', start)
  const stages = [{ id: 'S4' }, { id: 'S5' }]
  for (const capturedStageIndex of [0, 1]) for (const visible of [true, false]) {
    const layers = []
    const state = { D: { config: MAP_BY_ID.ascent, stages, capturedStageIndex, interiorOverlays: visible ? [overlay, d2Overlay] : [],
      imgs: { [overlay.url]: 'data:image/webp;base64,c', [d2Overlay.url]: 'data:image/webp;base64,d2' } }, L: {
      map: () => ({ fitBounds() {}, setMaxBounds() {} }), CRS: { Simple: {} }, latLngBounds: () => ({}),
      tileLayer: () => ({ getTileUrl() {}, addTo() {} }),
      imageOverlay: (url, bounds, options) => ({ addTo() { layers.push({ url, bounds, options }) } }),
    } }
    vm.runInNewContext(source.slice(start, end), state)
    const expected = visible ? [overlay, d2Overlay] : []
    assert.equal(layers.length, expected.length)
    for (const [index, layer] of layers.entries()) {
      assert.equal(layer.url, state.D.imgs[expected[index].url])
      assert.equal(layer.options.pane, 'tilePane')
      assert.equal(layer.options.zIndex, 5 + index)
      assert.equal(layer.options.interactive, false)
      assert.equal(layer.bounds, expected[index].bounds)
    }
  }
})
