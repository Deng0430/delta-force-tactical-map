const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')
const { collectPagesAssets, checkPagesAssets } = require('./prepare-pages-assets.cjs')

function loadPublicPaths(siteBase) {
  const file = path.resolve(__dirname, '../../../packages/ui/src/public-path.ts')
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  new Function('exports', '__DELTAFORCE_SITE_BASE__', code)(module.exports, siteBase)
  return module.exports
}

test('project-site routes rebase once; packaged roots, CDN and inline URLs stay unchanged', () => {
  const { publicPath } = loadPublicPaths('/test-repo/')
  assert.equal(publicPath('/'), '/test-repo/')
  assert.equal(publicPath('/mode-config.html'), '/test-repo/mode-config.html')
  assert.equal(publicPath('/maps/base/{z}_{x}_{y}.webp'), '/test-repo/maps/base/{z}_{x}_{y}.webp')
  assert.equal(publicPath('/icons/车辆.png?v=2#part'), '/test-repo/icons/车辆.png?v=2#part')
  assert.equal(publicPath('/test-repo/icons/a.png'), '/test-repo/icons/a.png')
  for (const u of ['https://game.gtimg.cn/maps/tile.jpg', '//cdn.example.test/maps/tile.jpg', 'data:image/png;base64,abc', 'blob:example']) {
    assert.equal(publicPath(u), u)
  }
  for (const base of [undefined, '/']) {
    assert.equal(loadPublicPaths(base).publicPath('/maps/base/3_5_2.webp'), '/maps/base/3_5_2.webp')
  }
})

test('Pages artifact includes current maps, interiors, height data and icons, without obsolete packs', () => {
  const assets = collectPagesAssets()
  assert.equal(new Set(assets).size, assets.length)
  assert.equal(checkPagesAssets(assets).length, assets.length)
  for (const file of [
    'nav_title.png',
    'updates.json',
    'icons/map-props/q_jd_a.png',
    'maps/ascent-pc-q80-v1/3_0_0.webp',
    'maps/ascent-c-interior-v1/section.webp',
    'maps/brokentrack-surfaces-v1/manifest.json',
    'maps/brokentrack-surfaces-v1/15_9.json',
    'maps/stormeye-surfaces-v3/manifest.json',
    'maps/stormeye-surfaces-v3/0_0.json',
  ]) assert.ok(assets.includes(file), file)
  assert.ok(!assets.some((file) => /^(?:demo|release|source)\/|^maps\/(?:trench-surfaces-v1|ascent-pc-s5-render-v1)\//.test(file)))
})

test('committed update manifest advertises the confirmed installers, not a rebuild of the same version', () => {
  const { createConfigLoader } = require('./lib/load-config-module.cjs')
  const { selectManifestUpdate } = createConfigLoader()('src/utils/appUpdates.ts')
  const [{ real }] = checkPagesAssets(['updates.json'])
  const manifest = JSON.parse(fs.readFileSync(real, 'utf8'))
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const update = selectManifestUpdate(manifest, '0.0.0', platform)
    assert.ok(update)
    assert.ok(update.downloadUrl.endsWith('/' + entry.installer))
    assert.equal(selectManifestUpdate(manifest, update.version, platform), null)
  }
})

test('a missing runtime resource fails the publication preflight', () => {
  assert.throws(() => checkPagesAssets(['maps/nonexistent-pages-test-pack/manifest.json']), /Missing 1 Pages runtime assets/)
})
