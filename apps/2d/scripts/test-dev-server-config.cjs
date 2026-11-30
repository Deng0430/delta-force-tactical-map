const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

async function config(mode = 'development') {
  const { resolveConfig } = await import('vite')
  return resolveConfig({}, 'serve', mode)
}

test('dependency scan starts at the two application pages, not the workspace', async () => {
  const resolved = await config()
  assert.deepEqual(resolved.optimizeDeps.entries, ['index.html', 'mode-config.html'])
  assert.equal(resolved.optimizeDeps.noDiscovery, true)
  for (const dependency of ['react-dom/client', 'react-leaflet', 'leaflet-draw', 'leaflet-rotate', '@tiptap/react', 'html-to-image', '@tauri-apps/api/core', '@capacitor/filesystem', '@capacitor/share']) {
    assert.ok(resolved.optimizeDeps.include.includes(dependency), `${dependency} must be pre-bundled`)
  }
  assert.equal(resolved.server.port, 5173)
  assert.equal(resolved.server.strictPort, true)
})

test('development watcher skips large non-runtime directories without disabling HMR', async () => {
  const resolved = await config()
  const ignored = resolved.server.watch.ignored
  for (const directory of ['.tools', 'src-tauri', 'android', 'source', 'map_source', 'tmp', 'release', 'release-*']) {
    assert.ok(ignored.includes(`**/${directory}/**`), `${directory} must not be watched`)
  }
  for (const directory of ['src', 'public', 'demo']) {
    assert.ok(!ignored.includes(`**/${directory}/**`), `${directory} must remain watched`)
  }
  const mapPatterns = ignored.filter((pattern) => pattern instanceof RegExp)
  const skipsMap = (filename) => mapPatterns.some((pattern) => pattern.test(filename))
  for (const separator of ['/', '\\']) {
    const fromAppRoot = (relative) => [resolved.root, ...relative.split('/')].join(separator)
    assert.ok(skipsMap(fromAppRoot('public/maps/ascent-pc-q80-v1/4_16_12.webp')))
    assert.ok(!skipsMap(fromAppRoot('public/maps')))
    assert.ok(!skipsMap(fromAppRoot('public/maps/ascent-d2-interior-v1')))
    assert.ok(!skipsMap(fromAppRoot('public/maps/ascent-d2-interior-v1/section.webp')))
  }
  assert.notEqual(resolved.server.hmr, false)
})

test('every third-party runtime import is covered when automatic discovery is disabled', async () => {
  const resolved = await config()
  const included = new Set(resolved.optimizeDeps.include)
  const sharedUi = path.resolve(__dirname, '../../../packages/ui/src')
  const uiAlias = resolved.resolve.alias.find(({ find }) => find === '@deltaforce/ui')
  assert.ok(uiAlias, 'shared UI should be resolved as workspace source')
  assert.equal(path.resolve(uiAlias.replacement), sharedUi)
  function checkImport(specifier, filename) {
    if (!specifier || /^[./]/.test(specifier) || /\.css(?:\?|$)|\?raw$/.test(specifier)) return
    if (specifier.startsWith('@deltaforce/ui/')) {
      const source = path.resolve(sharedUi, specifier.slice('@deltaforce/ui/'.length))
      assert.ok(source.startsWith(sharedUi + path.sep)
        && ['.ts', '.tsx'].some(extension => fs.existsSync(source + extension)), specifier)
      return
    }
    assert.ok(included.has(specifier), `${filename}: add ${specifier} to optimizeDeps.include`)
  }
  function checkDirectory(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name)
      if (entry.isDirectory()) { checkDirectory(filename); continue }
      if (!/\.[jt]sx?$/.test(filename) || filename.endsWith('.d.ts')) continue
      const ast = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
      function visit(node) {
        if (ts.isImportDeclaration(node)) {
          const clause = node.importClause
          const bindings = clause?.namedBindings
          const typeOnly = clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings)
            && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly))
          if (!typeOnly) checkImport(node.moduleSpecifier.text, filename)
        } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
          checkImport(node.moduleSpecifier?.text, filename)
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
          checkImport(node.arguments[0].text, filename)
        }
        ts.forEachChild(node, visit)
      }
      visit(ast)
    }
  }
  checkDirectory('src')
  checkDirectory(sharedUi)
})

test('release entry points and desktop development URL stay unchanged', async () => {
  const resolved = await config('release')
  assert.deepEqual(resolved.build.rolldownOptions.input, {
    main: 'index.html', modeConfig: 'mode-config.html',
  })
  const desktop = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'))
  assert.equal(desktop.build.devUrl, 'http://127.0.0.1:5173')
  assert.match(fs.readFileSync('start-server.bat', 'utf8'), /--port 5173 --strictPort/)
})
