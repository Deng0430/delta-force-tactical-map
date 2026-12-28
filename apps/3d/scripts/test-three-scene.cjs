/* Loads the actual scene adapter and all shipped buffers. Verifies CPU geometry,
 * sampling and picking only; it deliberately makes no WebGL pixel claims. */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

async function main() {
  const root = path.resolve(__dirname, '..')
  const { build } = await import('rolldown')
  const THREE = await import('three')
  const output = path.join(root, 'tmp/tests-three-scene/runtime.mjs')
  await fs.mkdir(path.dirname(output), { recursive: true })
  await build({ input: path.join(root, 'src/three/TrenchScene.ts'), external: ['three'], output: { file: output, format: 'esm' }, logLevel: 'silent' })
  const { TrenchScene } = await import(pathToFileURL(output).href)
  let readCount = 0
  // Exercise the exact runtime fetch/JSON/Base64/gzip path with shipped files.
  globalThis.fetch = async (url) => {
    const relative = String(url).replace(/^\/scene\/trench\//, '')
    assert(!relative.includes('..'))
    readCount++
    // Keep the legacy adapter's regression independent from the default source
    // profile; test-trench-original.cjs exercises that active profile separately.
    let body=await fs.readFile(path.join(root, 'public/scene/trench', relative))
    if(relative==='manifest.json'){
      const fixture=JSON.parse(body);delete fixture.geometry.originalUrl;body=JSON.stringify(fixture)
    }
    return new Response(body, { headers: { 'Content-Type': 'application/json' } })
  }
  const originalLoad = THREE.TextureLoader.prototype.loadAsync
  THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture()
  const terrain = new TrenchScene('trench','archive'), progress = []
  try {
    await terrain.load((message, fraction) => progress.push([message, fraction]), new AbortController().signal)
  } finally { THREE.TextureLoader.prototype.loadAsync = originalLoad }
  const objectManifest=terrain.manifest.geometry.objectsUrl?JSON.parse(await fs.readFile(path.join(root,'public/scene/trench',terrain.manifest.geometry.objectsUrl),'utf8')):null
  const addedInstances=objectManifest?.stats.instances??0,addedMeshes=objectManifest?.stats.meshes??0,addedTriangles=objectManifest?.stats.trianglesInstanced??0
  assert.equal(readCount, 3+(objectManifest?2:0))
  assert.equal(terrain.heights.length, 601 * 601)
  assert(terrain.renderStats.batches <= 180+addedMeshes, `too many scene submissions: ${terrain.renderStats.batches}`)
  const objects = terrain.root.children.filter(child => child.isInstancedMesh)
  assert.equal(objects.reduce((sum, object) => sum + object.count, 0) + terrain.root.children.reduce((sum, object) => sum + (object.userData.placements ?? 0), 0), 10515+addedInstances)
  assert.equal(terrain.root.children.filter(object => object !== terrain.terrainMesh).reduce((sum, object) => sum + object.geometry.index.count / 3 * (object.isInstancedMesh ? object.count : 1), 0), terrain.manifest.stats.trianglesInstanced+addedTriangles)
  assert.equal(progress.at(-1)[1], 1)
  assert.equal(terrain.collision.stats.instances,terrain.manifest.stats.instances+addedInstances)
  assert.equal(terrain.collision.stats.shapes,terrain.manifest.geometry.meshes.length+addedMeshes)
  assert.equal(terrain.collision.stats.builtTrees,0)
  console.log(`PASS All 10,515 placements and 2,202,186 triangles preserved in ${terrain.renderStats.batches} batches (previously 919)`)

  for (const [lat, lng] of [[0, 0], [-128, 128], [-256, 256], [-81.3, 176.2]]) {
    const point = terrain.toWorld(lat, lng)
    const back = terrain.toLatLng(point)
    assert(Math.abs(back[0] - lat) < 1e-8 && Math.abs(back[1] - lng) < 1e-8)
    assert(Number.isFinite(point.y))
  }
  const midpoint = terrain.toWorld(-128, 128)
  assert.equal(midpoint.y, terrain.heights[300 * 601 + 300])
  const initialHeight = midpoint.y
  terrain.setExaggeration(2)
  assert.equal(terrain.toWorld(-128, 128).y, initialHeight * 2)
  assert.equal(terrain.root.scale.y, 2)
  console.log('PASS Terrain bilinear sampling, round trips and exaggeration keep metric coordinates')

  terrain.setExaggeration(1)
  terrain.root.updateMatrixWorld(true)
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 1000, 0), new THREE.Vector3(0, -1, 0))
  const hit = ray.intersectObjects(terrain.pickable, false)[0]
  assert(hit)
  assert(Math.abs(hit.point.y - initialHeight) < .01)
  const fastHit = terrain.raycastSurface(ray.ray)
  assert(fastHit && Math.abs(fastHit.y - initialHeight) < .01)
  assert.equal(terrain.raycastSurface(new THREE.Ray(new THREE.Vector3(900, 1000, 900), new THREE.Vector3(0, -1, 0))), null)
  for (const [x,z] of [[31.2,52.7],[-123.7,90.5],[277.2,-214.3]]) {
    ray.set(new THREE.Vector3(x,1000,z),new THREE.Vector3(0,-1,0))
    const surface=ray.intersectObject(terrain.terrainMesh,false)[0]
    assert(surface&&Math.abs(surface.point.y-terrain.sampleDisplayHeight(x,z))<.001,'display height must match coarse triangles')
  }
  const probes = Array.from({ length: 40 }, (_, i) => new THREE.Ray(new THREE.Vector3((i % 8 - 3) * 60, 800, (Math.floor(i / 8) - 2) * 90), new THREE.Vector3(0, -1, 0)))
  let start = performance.now()
  for (const probe of probes) terrain.raycastSurface(probe)
  const fastMs = performance.now() - start
  start = performance.now()
  for (const probe of probes) { ray.ray.copy(probe); ray.intersectObjects(terrain.pickable, false) }
  console.log(`BENCH 40 terrain picks: height field ${fastMs.toFixed(2)} ms; triangle traversal ${(performance.now() - start).toFixed(2)} ms`)
  terrain.setMode('height')
  assert.equal(terrain.terrainMesh.material.vertexColors, true)
  terrain.setMode('structure')
  assert.equal(terrain.terrainMesh.material.wireframe, true)
  terrain.setMode('material')
  assert.equal(terrain.terrainMesh.material.wireframe, false)
  assert(terrain.terrainMesh.material.map)
  const bases = new Map(terrain.root.children.filter(object => object.isMesh).map(object => [object, object.geometry]))
  const refinedObjects = terrain.manifest.geometry.detail.meshes.map(mesh => terrain.root.children.find(object => object.name === terrain.manifest.geometry.meshes.find(base => base.id === mesh.id).name))
  assert.equal(refinedObjects.length, 24)
  for (const object of terrain.root.children.filter(object => object !== terrain.terrainMesh)) {
    assert.equal(object.geometry.getAttribute('sourceUv').count, object.geometry.getAttribute('position').count)
    assert.equal(object.geometry.getAttribute('sourceTile').count, object.geometry.getAttribute('position').count)
  }
  const sourceMaterial = refinedObjects[0].material
  const shader = { uniforms: {}, vertexShader: '#include <project_vertex>', fragmentShader: '#include <color_fragment>\n#include <normal_fragment_maps>' }
  sourceMaterial.onBeforeCompile(shader)
  assert(shader.vertexShader.includes('instanceMatrix * surfacePoint'), 'world projection must honor repeated instance transforms')
  assert.equal(shader.uniforms.sourceAverage.value.format, THREE.RGBAFormat)
  assert.equal(shader.uniforms.sourceAverage.value.image.data.length, 64 * 4)
  assert.equal(shader.uniforms.sourceColor.value.colorSpace, THREE.SRGBColorSpace)
  console.log('PASS Source UVs survive batching and instancing; shared atlases use safe RGBA sRGB averages')

  THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture()
  try {
    const first = terrain.refine(), second = terrain.refine()
    assert.equal(first, second, 'pending detail loads should be shared')
    await first
    assert.equal(readCount, 4+(objectManifest?2:0), 'detail geometry should fetch once, only after refinement is requested')
    await terrain.refine()
    assert.equal(readCount, 4+(objectManifest?2:0))
  } finally { THREE.TextureLoader.prototype.loadAsync = originalLoad }
  const camera = new THREE.PerspectiveCamera()
  const target = refinedObjects[0], sphere = target.boundingSphere.clone()
  camera.position.copy(sphere.center).add(new THREE.Vector3(sphere.radius + 180, 0, 0))
  terrain.update(camera, false, () => {})
  assert.notEqual(target.geometry, bases.get(target))
  assert(target.geometry.index.count > bases.get(target).index.count)
  camera.position.copy(sphere.center).add(new THREE.Vector3(sphere.radius + 220, 0, 0))
  terrain.update(camera, false, () => {})
  assert.notEqual(target.geometry, bases.get(target), 'LOD hysteresis avoids boundary flicker')
  camera.position.set(4000, 2000, 4000)
  terrain.update(camera, false, () => {})
  for (const object of refinedObjects) assert.equal(object.geometry, bases.get(object))
  assert.equal(terrain.renderStats.triangles, terrain.manifest.stats.trianglesInstanced+addedTriangles)
  assert.equal(terrain.renderStats.fineModels, 0)
  console.log('PASS Fine geometry loads once on demand, switches near/far with hysteresis, and keeps distant triangle counts unchanged')

  camera.position.set(0, initialHeight + 80, 0)
  terrain.update(camera, true, () => {})
  await terrain.fineTerrainLoad
  terrain.update(camera, true, () => {})
  const patch = terrain.root.children.find(object => object.name === '堑壕战近景地形')
  assert(patch && patch.visible)
  assert.equal(patch.geometry.getAttribute('position').count, 129 * 129)
  assert.equal(patch.geometry.index.count / 3, 32768)
  assert(terrain.terrainMesh.geometry.index.array.some((value, i, values) => i > 10 && value === 0 && values[i - 1] === 0))
  const patchPositions = patch.geometry.getAttribute('position'), patchUv = patch.geometry.getAttribute('uv')
  terrain.root.updateMatrixWorld(true)
  const px=patchPositions.getX(129*64+64)+1.3,pz=patchPositions.getZ(129*64+64)+1.7
  ray.set(new THREE.Vector3(px,1000,pz),new THREE.Vector3(0,-1,0))
  const displayed=ray.intersectObject(patch,false)[0]
  assert(displayed&&Math.abs(displayed.point.y-terrain.sampleDisplayHeight(px,pz))<.001,'display height must match the fine patch')
  for (const i of [1, 127, 129, 387, 129 * 128 + 1]) {
    const x = patchPositions.getX(i), z = patchPositions.getZ(i)
    const expected = (i % 129 === 0 || i % 129 === 128)
      ? (terrain.sampleHeight(x, z - 2) + terrain.sampleHeight(x, z + 2)) / 2
      : (terrain.sampleHeight(x - 2, z) + terrain.sampleHeight(x + 2, z)) / 2
    assert(Math.abs(patchPositions.getY(i) - expected) < .001, 'fine/coarse edge crack')
    assert(Math.abs(patchUv.getX(i) - (x + 600) / 1200) < 1e-6)
    assert(Math.abs(patchUv.getY(i) - (600 - z) / 1200) < 1e-6)
  }
  terrain.update(camera, false, () => {})
  assert.equal(terrain.terrainMesh.geometry, bases.get(terrain.terrainMesh))
  assert.equal(patch.visible, false)
  assert.deepEqual(terrain.terrainMesh.geometry.index.array, terrain.baseTerrainIndices)
  const oldGeometry = patch.geometry, oldCenter = terrain.fineTerrainCenter.slice()
  camera.position.set(400, terrain.sampleHeight(400, 400) + 80, 400)
  camera.lookAt(400, terrain.sampleHeight(400, 400), 400)
  terrain.update(camera, true, () => {})
  await terrain.fineTerrainLoad
  terrain.update(camera, true, () => {})
  assert.notEqual(patch.geometry, oldGeometry)
  assert.notDeepEqual(terrain.fineTerrainCenter, oldCenter)
  const oldCell = (oldCenter[1] * 300 + oldCenter[0]) * 6
  assert.deepEqual(terrain.terrainMesh.geometry.index.array.slice(oldCell, oldCell + 6), terrain.baseTerrainIndices.slice(oldCell, oldCell + 6))
  camera.position.set(0, 2000, 0)
  terrain.update(camera, true, () => {})
  assert.equal(patch.visible, false)
  assert.deepEqual(terrain.terrainMesh.geometry.index.array, terrain.baseTerrainIndices)
  const refinedGround = terrain.terrainMesh.material.map
  terrain.setMode('height'); assert.equal(terrain.terrainMesh.material.map, null)
  terrain.setMode('material'); assert.equal(terrain.terrainMesh.material.map, refinedGround)
  console.log('PASS Clear quality builds a bounded 2m patch with crack-free edges and registered UVs; balanced mode restores the coarse terrain')

  // Disposal during a pending decode must neither attach meshes nor start images.
  const disposedScene = new TrenchScene('trench','archive')
  THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture()
  await disposedScene.load(() => {}, new AbortController().signal)
  const priorFetch = globalThis.fetch
  let release
  globalThis.fetch = async url => { await new Promise(resolve => { release = resolve }); return priorFetch(url) }
  const pending = disposedScene.refine()
  disposedScene.dispose()
  release()
  await pending
  globalThis.fetch = priorFetch
  THREE.TextureLoader.prototype.loadAsync = originalLoad
  assert.equal(disposedScene.root.children.length, 0)
  assert.equal(disposedScene.detailObjects.size, 0)
  console.log('PASS Disposing a scene during deferred loading prevents stale geometry and texture attachment')
  terrain.dispose()
  assert.equal(terrain.root.children.length, 0)
  console.log('PASS Terrain picking, display switches and disposal work with actual geometry')
  console.log('\n7 runtime scene checks passed.')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
