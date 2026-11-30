const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const ts = require('typescript')
const pkg = require('../package.json')
const config = require('../src-tauri/tauri.conf.json')
const source = fs.readFileSync('src/platform/desktop.ts', 'utf8')
function fixture() {
  const module = { exports: {} }
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(code, { module, exports: module.exports, window: {}, console })
  return module.exports
}
function storage(initial = {}, failAt = '') {
  const entries = new Map(Object.entries(initial))
  return { getItem: k => entries.get(k) ?? null, removeItem: k => entries.delete(k),
    setItem: (k, v) => { if (k === failAt) throw new Error('quota'); entries.set(k, v) }, entries }
}
test('Windows build has no Electron runtime or Electron scripts', () => {
  assert.equal(pkg.devDependencies.electron, undefined)
  assert.equal(pkg.devDependencies['electron-builder'], undefined)
  assert.equal(pkg.scripts['electron:dev'], undefined)
  assert.match(pkg.scripts['build:win'], /desktop\.cjs build/)
  assert.equal(config.build.frontendDist, '../dist')
  assert.equal(config.build.windows.staticVCRuntime, true)
  assert.equal(config.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper')
  assert.equal(config.bundle.windows.minimumWebview2Version, '120.0.0.0')
  assert.deepEqual(config.app.windows, [])
})
test('CSP retains nonces and blocks all inline style/event attributes', () => {
  const directives = new Map(config.app.security.csp.split(';').map((part) => {
    const [name, ...sources] = part.trim().split(/\s+/)
    return [name, sources]
  }))
  assert.deepEqual(directives.get('style-src-attr'), ["'none'"])
  assert.deepEqual(directives.get('script-src-attr'), ["'none'"])
  assert.deepEqual(directives.get('style-src'), ["'self'"])
  assert.deepEqual(directives.get('script-src'), ["'self'"])
  assert.doesNotMatch(config.app.security.csp, /unsafe-inline|unsafe-eval/)
  assert.equal(config.app.security.dangerousDisableAssetCspModification, undefined)
  assert.deepEqual(directives.get('object-src'), ["'none'"])
})
test('migration preserves existing data and only imports application keys', () => {
  const api = fixture(), s = storage({ 'deltaforce-test': 'new' })
  assert.equal(api.importLegacyEntries(s, { 'deltaforce-test': 'old', 'deltaforce-tactical-map-v1': '{"maps":{}}', unrelated: 'no' }), 1)
  assert.equal(s.getItem('deltaforce-test'), 'new')
  assert.equal(s.getItem('unrelated'), null)
  assert.equal(s.getItem(api.DESKTOP_MIGRATION_KEY), 'imported')
})
test('migration rolls back every inserted key when localStorage is full', () => {
  const api = fixture(), s = storage({ 'deltaforce-existing': 'keep' }, 'deltaforce-b')
  assert.throws(() => api.importLegacyEntries(s, { 'deltaforce-a': 'a', 'deltaforce-b': 'b' }), /quota/)
  assert.deepEqual([...s.entries], [['deltaforce-existing', 'keep']])
})
test('malformed JSON is rejected before writing any migration keys', () => {
  const api = fixture(), s = storage()
  assert.throws(() => api.importLegacyEntries(s, { 'deltaforce-a': 'a', 'deltaforce-tactical-map-v1': '{' }))
  assert.equal(s.entries.size, 0)
})
test('release pruning never changes public source assets', () => {
  const script = fs.readFileSync(path.join(__dirname, 'prepare-desktop-assets.cjs'), 'utf8')
  assert.match(script, /path\.resolve\(__dirname, '\.\.', 'dist'\)/)
  assert.match(script, /target\.startsWith/)
  for (const name of ['ascent-pc-q80-v1', 'ascent-surfaces-v3', 'trench-surfaces-v4']) assert.doesNotMatch(script, new RegExp(name))
})
