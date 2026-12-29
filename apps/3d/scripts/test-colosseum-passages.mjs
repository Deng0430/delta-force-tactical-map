// Use the shipped mesh, navigation and camera. Only browser IO is stubbed.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as THREE from 'three'
import { build } from 'rolldown'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'tmp/tests-colosseum-passages')
await mkdir(output, { recursive: true })
await build({
  input: ['TrenchScene', 'ExplorerCamera'].map(name => path.join(root, 'src/three', name + '.ts')),
  external: id => id === 'three' || id.startsWith('three/'),
  output: { dir: output, format: 'esm', entryFileNames: '[name].mjs' },
  logLevel: 'silent',
})
const load = name => import(pathToFileURL(path.join(output, name + '.mjs')).href)
const { TrenchScene } = await load('TrenchScene')
const { ExplorerCamera, EXPLORER_EYE_HEIGHT } = await load('ExplorerCamera')

const { fetch, window, document } = globalThis
const loadImage = THREE.TextureLoader.prototype.loadAsync
globalThis.window = new EventTarget()
globalThis.document = new EventTarget()
globalThis.fetch = async url => {
  assert(String(url).startsWith('/scene/colosseum/'))
  return new Response(await readFile(path.join(root, 'public', String(url))))
}
THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture({ width: 2048, height: 2048 })
const scene = new TrenchScene('colosseum')
const camera = new THREE.PerspectiveCamera(43, 1, 1, 8000)
const target = new THREE.Vector3()
const walk = new ExplorerCamera(camera, new EventTarget(), target, scene.explorationFloor, () => {}, () => {},
  (from, to) => scene.collision.move(from, to, scene.exaggeration))
try {
  await scene.load(() => {}, new AbortController().signal)
  const { openings, terrain } = scene.manifest
  const step = terrain.step / openings.divisions
  const probes = [[0, 0], [-.49, -.49], [-.49, .49], [.49, -.49], [.49, .49]]
  let cells = 0
  for (const [j, ...runs] of openings.rows) {
    for (let k = 0; k < runs.length; k += 2) {
      for (let i = runs[k]; i < runs[k + 1]; i++) {
        for (const [dx, dz] of probes) {
          const x = terrain.minX + (i + .5 + dx) * step
          const z = terrain.minZ + (j + .5 + dz) * step
          assert(scene.isTerrainOpening(x, z))
          const h = scene.sampleDisplayHeight(x, z)
          assert.notEqual(scene.collision.floorBelow(x, z, h + .55, h - 12), null, `missing support at ${x}, ${z}`)
        }
        cells++
      }
    }
  }
  assert.equal(cells, openings.cells)
  assert.equal(cells, 5392)
  console.log('PASS Colosseum: floor support at centres and four inside corners of', cells, 'open cells')

  // Both the overlay picker and the actual ground triangle mesh must be open.
  // Map-edge padding, adjacent paving and the roof over the stairs stay solid.
  for (const [x, z, open] of [
    [-26.56, 253.65, true], [-101.56, -282.81, true],
    [-26.56, 252.5, false], [-22, 254, false], [-900, -800, false], [900, 800, false],
  ]) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 150, z), new THREE.Vector3(0, -1, 0))
    assert.equal(scene.isTerrainOpening(x, z), open)
    assert.equal(scene.raycastSurface(ray.ray) === null, open)
    assert.equal(ray.intersectObject(scene.terrainMesh).length === 0, open)
  }
  console.log('PASS Colosseum: terrain picking and rendered openings agree without cutting exterior padding')

  // Walk down the southern stairwell and continue under the uncut upper floor.
  // Test the reverse trip as well: falling through an unsupported hole is not a pass.
  camera.position.set(-35, 26, 254)
  target.set(-20, 0, 254)
  walk.enter()
  const start = camera.position.clone()
  walk.setStick(0, 1)
  for (const bearing of [-90, 90]) {
    walk.setBearing(bearing)
    for (let frame = 0; frame < 180; frame++) {
      const before = camera.position.y
      walk.update(1 / 60)
      assert(Math.abs(camera.position.y - before) <= .551, 'camera snapped between levels')
    }
    const { x, y, z } = camera.position
    if (bearing === -90) {
      assert(x > -22 && !scene.isTerrainOpening(x, z))
      assert(y < scene.sampleDisplayHeight(x, z) - 4)
      assert(Math.abs(y - EXPLORER_EYE_HEIGHT - 18.23) < .1)
    } else {
      assert(camera.position.distanceTo(start) < .2)
    }
  }
  console.log('PASS Colosseum: down the south stairs, below the upper floor, and back to street level')
} finally {
  walk.dispose()
  scene.dispose()
  THREE.TextureLoader.prototype.loadAsync = loadImage
  Object.assign(globalThis, { fetch, window, document })
}
