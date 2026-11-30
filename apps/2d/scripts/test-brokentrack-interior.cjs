const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const app = path.resolve(__dirname, '..')
const load = createConfigLoader(app)
const config = load('src/config/maps.ts').MAP_BY_ID.brokentrack
const manifest = load('public/maps/brokentrack-interior-v1/manifest.json')

test('Derail layers match their published images and the native registration', () => {
  const { worldXAtLatZeroMetres: x0, worldYAtLngZeroMetres: y0, metresPerMapUnit: unit } = manifest.coordinateTransform
  assert.equal(config.interiorOverlays.length, manifest.overlays.length)
  const imageSha256 = (url) => createHash('sha256').update(fs.readFileSync(path.join(app, 'public', url.slice(1)))).digest('hex')
  for (const overlay of config.interiorOverlays) {
    const resource = manifest.overlays.find((entry) => entry.id === overlay.id)
    assert.ok(resource, overlay.id)
    const [x1, x2, y1, y2] = resource.worldBoundsBlenderMetres
    assert.deepEqual(overlay.bounds, [[(x0-x2)/unit, (y1-y0)/unit], [(x0-x1)/unit, (y2-y0)/unit]])
    assert.equal(overlay.url, resource.url)
    assert.equal(imageSha256(overlay.url), resource.assetSha256)
  }
})

test('Derail B1 is covered by the rebuilt underpass, including low cover and no bridge deck', () => {
  const b = manifest.overlays.find((entry) => entry.id === 'brokentrack-b-under-bridge')
  const { extraction } = b
  assert.equal(extraction.bridgeDeckRendered, false)
  assert.ok(extraction.visibleCoverInstanceCount > 100 && extraction.visibleCoverInstanceCount <= extraction.sourceCoverInstanceCount)
  assert.ok(extraction.coverProjectedPixels > 20_000)
  assert.deepEqual(b.imageSize, [1188, 960])
  assert.ok(b.transparentBackgroundPixels > 0)
  assert.equal(manifest.bakedObjectiveLabels, false)
  assert.equal(manifest.bakedCaptureAreas, false)
  const { maps } = load('src/config/brokentrackGameplayData.json')
  const point = maps['attack-defense'].pc.objectives.find((entry) => entry.stageId === 'S2' && entry.name === '据点B1')
  const [[south, west], [north, east]] = b.bounds
  assert.ok(south < point.lat && point.lat < north && west < point.lng && point.lng < east)
})
