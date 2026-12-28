import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
test('both development applications keep independent entries and dependencies', () => {
  for (const app of ['2d', '3d']) for (const relative of ['package.json', 'src/App.tsx', 'vite.config.ts']) assert.ok(fs.existsSync(path.join(root, 'apps', app, relative)))
  assert.notEqual(fs.realpathSync(path.join(root, 'apps/2d')), fs.realpathSync(path.join(root, 'apps/3d')))
  const runner = fs.readFileSync(path.join(root, 'scripts/run-app.cjs'), 'utf8')
  assert.ok(runner.includes("path.join(root, 'apps', app)"))
})
test('raw source/resource aliases cannot be published through Git', () => {
  for (const relative of ['apps/2d/source', 'apps/3d/source', 'apps/3d/resources', 'apps/2d/.tools', 'apps/2d/src-tauri/target', 'apps/3d/public/scene/trench/closeup', 'apps/2d/dist-unified', 'runtime/3d']) {
    // A trailing slash tests a directory rule even after the user cleans that cache.
    const result = spawnSync('git', ['check-ignore', relative + '/'], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, relative)
  }
  for (const relative of ['trench/manifest.json', 'vehicles/build-report.json', 'ascent/models-999.json']) {
    const result = spawnSync('git', ['check-ignore', 'apps/3d/public/scene/' + relative], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, relative)
  }
})
test('legacy wholesale copy is disabled instead of silently overwriting 3D', () => {
  const result = spawnSync(process.execPath, ['scripts/sync-2d-base.cjs'], { cwd: path.join(root, 'apps/3d'), encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.ok(result.stderr.includes('复制同步已停用'))
  assert.ok(fs.existsSync(path.join(root, 'apps/3d/docs/legacy-sync-2d-base.cjs.txt')))
})
test('shared foundations have no dependency on either renderer or browser storage', () => {
  const source = fs.readFileSync(path.join(root, 'packages/core/src/contracts.ts'), 'utf8')
  assert.doesNotMatch(source, /(?:from\s+['"](?:react|leaflet|three)|localStorage|sessionStorage|document\.)/)
})

test('tooling paths derive from the canonical workspace and Python has a pinned rebuild entry', () => {
  const paths = fs.readFileSync(path.join(root, 'scripts/workspace-paths.cjs'), 'utf8')
  assert.ok(paths.includes("path.resolve(__dirname, '..')"))
  assert.doesNotMatch(paths, /D:[/\\]+Programming[/\\]+(?:map-tools|map-tool-3D)/i)
  assert.ok(fs.existsSync(path.join(root, 'tools/python/requirements-extraction.lock.txt')))
  assert.ok(fs.existsSync(path.join(root, 'scripts/rebuild-python.ps1')))
})
