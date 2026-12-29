// Read the *packaged* runtime tree with the production loaders, without a
// browser, network or graphics device. WebP dimensions and resize requests are
// checked here; pixel decoding and WebGL are separate device-level checks.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as THREE from 'three'
import { build } from 'rolldown'
import { THREE_MAP_IDS } from '../src/config/mapSceneRegistry.ts'

const root = path.resolve(import.meta.dirname, '..')
const sceneDir = path.resolve(root, '../2d/dist-unified/scene')
const files = new Set((await readdir(sceneDir, { recursive: true, withFileTypes: true }))
  .filter(f => f.isFile()).map(f => '/scene/' + path.relative(sceneDir, path.join(f.parentPath, f.name)).split(path.sep).join('/')))
const remaining = new Set(files)
const output = path.join(root, 'tmp/tests-runtime-catalog')
await mkdir(output, { recursive: true })
await build({
  input: ['TrenchScene', 'ThreeGroundLayer'].map(name => path.join(root, 'src/three', name + '.ts')),
  external: ['three'], output: { dir: output, format: 'esm', entryFileNames: '[name].mjs' }, logLevel: 'silent',
})
const load = name => import(pathToFileURL(path.join(output, name + '.mjs')).href)
const { TrenchScene } = await load('TrenchScene')
const { ThreeGroundLayer } = await load('ThreeGroundLayer')

globalThis.window = new EventTarget()
globalThis.fetch = async (url, options) => {
  assert.ok(remaining.delete(url), 'unexpected or duplicate request: ' + url)
  const body = await readFile(path.join(sceneDir, url.slice('/scene/'.length)), { signal: options?.signal })
  return new Response(body, { headers: { 'Content-Type': url.endsWith('.webp') ? 'image/webp' : 'application/json' } })
}

const live = new Set()
globalThis.createImageBitmap = async (blob, options) => {
  const b = Buffer.from(await blob.arrayBuffer())
  assert.equal(b.toString('ascii', 8, 12), 'WEBP')
  const type = b.toString('ascii', 12, 16)
  assert.ok(['VP8 ', 'VP8X'].includes(type))
  const width = type === 'VP8X' ? 1 + b.readUIntLE(24, 3) : b.readUInt16LE(26) & 0x3fff
  const height = type === 'VP8X' ? 1 + b.readUIntLE(27, 3) : b.readUInt16LE(28) & 0x3fff
  assert.ok(width === height && width > 0)
  const bitmap = {
    width: options.resizeWidth ?? width, height: options.resizeHeight ?? height,
    close() { assert.ok(live.delete(bitmap)) },
  }
  assert.ok(bitmap.width <= width && bitmap.height <= height)
  live.add(bitmap)
  return bitmap
}

async function checkMap(id, limit) {
  const terrain = new TrenchScene(id)
  terrain.textureLimit = limit
  const controller = new AbortController()
  let progress = 0
  try {
    await terrain.load((_, value) => { progress = value }, controller.signal)
    assert.equal(progress, 1)
    assert.ok(terrain.loaded)
    assert.equal(terrain.sourceRestorationIssues, 0)
    const { stats, geometry } = terrain.manifest
    assert.equal(terrain.collision.stats.instances, stats.instances)
    assert.equal(terrain.renderStats.triangles, stats.triangles)
    assert.ok(terrain.heights.every(Number.isFinite))
    assert.equal(live.size, 2)
    assert.deepEqual([...live].map(b => b.width).sort(), [Math.min(limit, 2048), Math.min(limit, geometry.colorAtlas.size)].sort())
    for (const [lat, lng] of [[-128, 128], [-94, 83], [-188, 180]]) {
      const point = terrain.toWorld(lat, lng)
      const hit = terrain.raycastSurface(new THREE.Ray(point.clone().setY(1500), new THREE.Vector3(0, -1, 0)))
      assert.ok(hit && point.distanceTo(hit) < .001, id + ' ray pick')
      const [a, b] = terrain.toLatLng(hit)
      assert.ok(Math.abs(a - lat) < 1e-6 && Math.abs(b - lng) < 1e-6)
    }
    const material = terrain.terrainMesh.material
    terrain.setMode('structure')
    assert.ok(material.wireframe)
    terrain.setMode('height')
    assert.equal(material.map, null)
    terrain.setMode('material')
    assert.equal(material.map.image.width, Math.min(limit, 2048))
    assert.equal(material.wireframe, false)
    if (id === 'flashpoint') {
      const atC1 = () => terrain.toWorld(-120.87768977337798,170.00786732696562)
      const phase = () => {
        const visible = new Set()
        terrain.root.traverseVisible(node => { if (node.userData.phase) visible.add(node.userData.phase) })
        return [...visible]
      }
      const floor = atC1()
      assert.deepEqual(phase(), ['standard'])
      assert.ok(Math.abs(floor.y + 77.5) < .1)
      terrain.setMajorEvent(true)
      assert.deepEqual(phase(), ['event'])
      const pit = atC1()
      assert.ok(pit.y < floor.y - 20)
      const eye = pit.clone().add(new THREE.Vector3(0,1.7,0))
      assert.equal(terrain.setMajorEvent(false,eye),true)
      assert.deepEqual(phase(), ['standard'])
      assert.equal(atC1().y, floor.y)
      assert.ok(Math.abs(eye.y - floor.y - 1.7) < .01)
      assert.equal(terrain.setMajorEvent(false,eye),false)
      console.log('PASS packaged C1: standard → event → standard without resource reload')
    }
    console.log('PASS', id, stats.instances, 'instances;', stats.triangles, 'triangles')
  } finally {
    controller.abort()
    terrain.dispose()
  }
  assert.equal(terrain.root.children.length, 0)
  assert.equal(live.size, 0)
  assert.equal(terrain.heights, null)
  assert.ok(!terrain.loaded)
}

let index = 0
for (const id of THREE_MAP_IDS) {
  await checkMap(id, [1024, 1536, Infinity][index++ % 3])
  globalThis.gc?.()
}

const scene = new THREE.Scene()
const layer = new ThreeGroundLayer({ scene })
const models = JSON.parse(await readFile(path.join(sceneDir, 'vehicles/manifest.json'), 'utf8')).vehicles
let disposed = 0
try {
  for (const [id, record] of Object.entries(models)) {
    const mesh = await layer.loadGeometry(id)
    assert.ok(mesh, id)
    assert.equal(mesh.getAttribute('position').count, record.vertexCount)
    assert.equal(mesh.index.count, record.indexCount)
    assert.ok(mesh.index.array.every(n => n < record.vertexCount))
    assert.ok(Number.isFinite(mesh.boundingSphere.radius) && mesh.boundingSphere.radius > 0)
    mesh.addEventListener('dispose', () => disposed++)
    assert.equal(await layer.loadGeometry(id), mesh)
  }
} finally {
  layer.dispose()
}
assert.equal(scene.children.length, 0)
assert.equal(disposed, Object.keys(models).length)
assert.deepEqual([...remaining], [])
console.log('PASS', THREE_MAP_IDS.size, 'maps,', disposed, 'vehicles,', files.size, 'packaged files; CPU checks only')
